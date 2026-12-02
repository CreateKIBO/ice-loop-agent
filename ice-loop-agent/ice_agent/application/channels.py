"""v3.29 多平台图文 RPC：渠道账号、平台稿（首期小红书）、导出图文包与人工作品登记。

所有调用按当前公众号工作区校验；channels.export_package 需桌面主进程的目录选择批准。
"""
from __future__ import annotations

from contextlib import closing
from typing import Any

from . import Handler, register

_ROUTES = {
    'channels.accounts_list': 'accounts_list', 'channels.account_save': 'account_save',
    'channels.account_archive': 'account_archive',
    'channels.drafts_list': 'drafts_list', 'channels.draft_create': 'draft_create', 'channels.draft_get': 'draft_get',
    'channels.draft_save': 'draft_save', 'channels.draft_archive': 'draft_archive',
    'channels.images': 'images', 'channels.source_images': 'source_images',
    'channels.source_compare': 'source_compare', 'channels.source_adopt': 'source_adopt', 'channels.source_ignore': 'source_ignore',
    'channels.draft_deliveries': 'draft_deliveries',
    'channels.copy_payload': 'copy_payload', 'channels.delivery_record': 'delivery_record', 'channels.export_package': 'export_package',
    'channels.verify_package': 'verify_package', 'channels.verify_package_at': 'verify_package_at',
    'channels.publication_register': 'publication_register', 'channels.publication_withdraw': 'publication_withdraw',
    # v3.33 规则实测值、原文段落、超长拆篇与图卡入库
    'channels.rules_get': 'rules_get', 'channels.rules_save': 'rules_save', 'channels.source_paragraphs': 'source_paragraphs',
    'channels.split_plan': 'split_plan', 'channels.draft_split': 'draft_split',
    'channels.split_result': 'split_result', 'channels.card_import': 'card_import',
}
# v3.31 可选 AI 改编：只产出建议，作者逐项采纳（ice_agent/channels/adapt.py）
_ADAPT = {'channels.adapt_start': 'start', 'channels.adapt_list': 'list', 'channels.adapt_get': 'get',
          'channels.adapt_cancel': 'cancel', 'channels.adapt_dismiss': 'dismiss', 'channels.adapt_apply': 'apply'}
# v3.32 平台后台实测：样稿、逐项记录与对照报告（ice_agent/channels/fieldtest.py）
_FIELD = {'channels.samples_create': 'samples_create', 'channels.field_tests': 'list', 'channels.field_test_create': 'create',
          'channels.field_test_save': 'save', 'channels.field_report': 'report'}
_H5 = {'channels.h5_history': 'history', 'channels.h5_start': 'start',
       'channels.h5_check': 'check', 'channels.h5_cancel': 'cancel'}
METHODS = frozenset(_H5) | frozenset(_ROUTES) | frozenset(_ADAPT) | frozenset(_FIELD)


def _saved(params: dict, result: dict) -> dict | None:
    changed = result.get('changed') if isinstance(result, dict) else None
    if not changed:
        return None  # 冲突或无变化不计入改稿次数
    return {'platform': result['platform'], 'draft_id': result['draft_id'], 'fields': ','.join(changed)[:40],
            'images': 'images' in changed}


# 作者试用记录（只记类型、时间和数量，不记正文）：用于统计每篇的准备时间、重复编辑、图片调整与发布后纠错。
_TRIAL = {
    'channels.draft_create': ('platform_draft', lambda p, r: None if r.get('replayed') else
                                   {'platform': r['platform'], 'draft_id': r['draft_id'],
                                                               'from_draft': bool(p.get('from_draft_id'))}),
    'channels.draft_save': ('platform_save', _saved),
    'channels.source_adopt': ('platform_save', lambda p, r: {'platform': r['platform'], 'draft_id': r['draft_id'],
                                                              'fields': 'source:' + ','.join(p.get('fields') or [])[:30],
                                                              'images': 'images' in (p.get('fields') or [])}),
    'channels.delivery_record': ('platform_copy', lambda p, r: {'draft_id': p.get('draft_id', '')}),
    'channels.export_package': ('platform_export', lambda p, r: {'draft_id': p.get('draft_id', ''), 'images': int(r.get('images', 0))}),
    'channels.publication_register': ('platform_publication', lambda p, r: None if r.get('replayed') else
                                      {'platform': r['platform'], 'draft_id': r['draft_id']}),
    'channels.draft_split': ('platform_save', lambda p, r: None if r.get('replayed') else
                             {'platform': r['draft']['platform'], 'draft_id': r['draft']['draft_id'],
                              'fields': f"split:{len(r['created']) + 1}", 'images': False}),
    'channels.adapt_start': ('platform_adapt_start', lambda p, r: {'draft_id': r['draft_id']}),
    'channels.adapt_apply': ('platform_adapt_apply', lambda p, r: {
        'draft_id': r['proposal']['draft_id'], 'accepted': len(r['proposal']['decision'].get('applied') or []),
        'total': len(r['proposal']['decision'].get('offered') or [])}),
}


@register
class ChannelsHandler(Handler):
    METHODS = METHODS

    def handle(self, method: str, params: dict) -> Any:
        from ..channels.service import ChannelService
        from ..domain.store import Store
        account = self.service._account()
        if params.get('account_id') not in (None, account['id']):
            raise ValueError('公众号已切换，请刷新后重试')
        with closing(Store(self.service.runtime / 'app.db')) as store:
            if method in _H5:
                from ..channels.handoff import Handoffs
                handler = Handoffs(ChannelService(self.service, store, account), getattr(self.service, 'douyin_h5_adapter', None))
                return getattr(handler, _H5[method])(params)
            if method in _ADAPT:
                result = self._adapt(store, account, method, params)
            elif method in _FIELD:
                from ..channels.fieldtest import FieldTests
                result = getattr(FieldTests(ChannelService(self.service, store, account)), _FIELD[method])(params)
            else:
                result = getattr(ChannelService(self.service, store, account), _ROUTES[method])(params)
            if method in _TRIAL and isinstance(result, dict):
                self._trial(store, account, method, params, result)
            return result

    def _adapt(self, store: Any, account: dict, method: str, params: dict) -> Any:
        import copy
        from ..channels.adapt import PlatformAdapt

        def submit(proposal_id: str, request: dict, cancel: Any) -> None:
            self.service.workers.submit(self._adapt_worker, copy.deepcopy(account), proposal_id, request, cancel)
        return getattr(PlatformAdapt(self.service, store, account, submit=submit), _ADAPT[method])(params)

    def _adapt_worker(self, account: dict, proposal_id: str, request: dict, cancel: Any) -> None:
        from ..channels.adapt import PlatformAdapt, release
        from ..domain.store import Store
        try:
            if cancel.is_set():
                return
            from ..skills import selection_for_document
            with closing(Store(self.service.runtime / 'app.db')) as probe:
                # Cancellation can commit between insertion and registration of the in-memory event.
                pending = probe.conn.execute(
                    "SELECT 1 FROM platform_proposals WHERE proposal_id=? AND account_id=? AND status='generating'",
                    (proposal_id, account['id'])).fetchone()
                if not pending:
                    return
                selection = selection_for_document(probe, account['id'], request['document_id'])
            engine, cfg, store = self.service._app(account_id=account['id'], skill_selection=selection)
            with closing(store):
                if cancel.is_set():
                    return
                engine.router.cancelled = cancel.is_set
                PlatformAdapt(self.service, store, account).run(
                    proposal_id, request, lambda req: engine.router.generate(req, max_attempts=1), profile=cfg.profile)
        except Exception as error:
            with closing(Store(self.service.runtime / 'app.db')) as store:
                PlatformAdapt(self.service, store, account)._finish(proposal_id, error=str(error) or 'AI 改编无法启动')
        finally:
            release(proposal_id)

    @staticmethod
    def _trial(store: Any, account: dict, method: str, params: dict, result: dict) -> None:
        """试用记录是旁路：只在作者开启试用时记录；失败不影响平台稿操作。"""
        try:
            from ..documents.trial import TrialLog
            kind, extract = _TRIAL[method]
            payload = extract(params, result)
            if payload is None:
                return
            document_id = result.get('document_id') or (result.get('draft') or {}).get('document_id')
            TrialLog(store, account).record(kind, document_id if isinstance(document_id, str) else None, **payload)
        except Exception:  # noqa: BLE001
            pass

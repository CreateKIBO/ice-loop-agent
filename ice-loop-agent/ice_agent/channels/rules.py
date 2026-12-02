"""平台规则：产品建议（公开资料、未实测）/ 必需 / 后台实测（可按账号）；只有硬限制的实测值才阻断导出。"""
from __future__ import annotations

from datetime import datetime

from ..documents.schema import DocumentError
from ..domain.types import now_iso
from . import common, platforms

class RulesMixin:

    # ------------------------------------------------ 规则：产品建议 / 必需 / 后台实测（可按账号）
    def rules_for(self, platform: str, channel_id: str = '') -> dict:
        spec = platforms.get(platform)
        rules = {k: {**v} for k, v in spec.rules.items()}
        rows = self.conn.execute("SELECT * FROM platform_rule_overrides WHERE account_id=? AND platform=? AND channel_id IN ('', ?)"
                                 " ORDER BY channel_id", (self.account_id, platform, channel_id or '')).fetchall()
        for row in rows:  # '' 先应用，具体账号后应用（优先）
            if row['rule_key'] not in rules:
                continue
            scope = '全部账号'
            if row['channel_id']:
                found = self.conn.execute('SELECT display_name FROM channel_accounts WHERE channel_id=? AND account_id=?',
                                          (row['channel_id'], self.account_id)).fetchone()
                scope = found['display_name'] if found else '已删除的账号'
            rules[row['rule_key']] = {'value': row['value'], 'kind': 'measured', 'hard': bool(row['hard']),
                                      'source': f'后台实测（{scope}）' + (f'：{row["note"]}' if row['note'] else ''),
                                      'checked': row['checked_at'], 'scope': scope, 'builtin': spec.rules[row['rule_key']]}
        return rules

    @staticmethod
    def _override_view(row) -> dict:
        return {'value': row['value'], 'hard': bool(row['hard']), 'note': row['note'], 'checked_at': row['checked_at']}

    def rules_get(self, params: dict) -> dict:
        platform = self._platform(params.get('platform'))
        channel_id = params.get('channel_id') or ''
        if channel_id:
            channel = self._channel(channel_id, active=False)
            if channel['platform'] != platform:
                raise DocumentError('所选账号不属于这个平台')
        overrides: dict = {'all': {}, 'channel': {}}
        rows = self.conn.execute(
            "SELECT * FROM platform_rule_overrides WHERE account_id=? AND platform=? AND channel_id IN ('', ?)",
            (self.account_id, platform, channel_id))
        for row in rows:
            overrides['channel' if row['channel_id'] else 'all'][row['rule_key']] = self._override_view(row)
        return {'platform': platform, 'channel_id': channel_id, 'rules': self.rules_for(platform, channel_id),
                'kinds': common.RULE_KIND_LABEL, 'overrides': overrides}

    def rules_save(self, params: dict) -> dict:
        """记录（或删除）一条后台实测值。只有作者标为“硬限制”的实测值才会阻断导出。"""
        platform = self._platform(params.get('platform'))
        spec = platforms.get(platform)
        channel_id = params.get('channel_id') or ''
        if channel_id:
            channel = self._channel(channel_id, active=False)
            if channel['platform'] != platform:
                raise DocumentError('所选账号不属于这个平台')
        key = params.get('key')
        if not isinstance(key, str) or key not in spec.rules or spec.rules[key]['kind'] == 'required':
            raise DocumentError('这项规则不能修改')
        value = params.get('value')
        with self.store.transaction():
            if 'expected_override' in params:
                row = self.conn.execute(
                    'SELECT * FROM platform_rule_overrides WHERE account_id=? AND platform=? AND channel_id=? AND rule_key=?',
                    (self.account_id, platform, channel_id, key)).fetchone()
                current = self._override_view(row) if row else None
                if params['expected_override'] != current:
                    raise DocumentError('这一范围的实测值已变化，请核对最新值后再操作')
            if value is None:
                self.conn.execute('DELETE FROM platform_rule_overrides WHERE account_id=? AND platform=? AND channel_id=? AND rule_key=?',
                                  (self.account_id, platform, channel_id, key))
            else:
                if type(value) is not int or not 1 <= value <= 100000:
                    raise DocumentError('实测值需为 1–100000 的整数')
                note = params.get('note', '')
                if not isinstance(note, str) or len(note) > 200:
                    raise DocumentError('说明最多 200 字')
                checked = params.get('checked_at') or now_iso()
                try:
                    datetime.fromisoformat(str(checked))
                except ValueError:
                    raise DocumentError('核验日期格式无效') from None
                self.conn.execute('INSERT OR REPLACE INTO platform_rule_overrides VALUES (?,?,?,?,?,?,?,?,?)',
                                  (self.account_id, platform, channel_id, key, value, 1 if params.get('hard') is True else 0,
                                   note.strip(), str(checked), now_iso()))
        return self.rules_get({'platform': platform, 'channel_id': channel_id})

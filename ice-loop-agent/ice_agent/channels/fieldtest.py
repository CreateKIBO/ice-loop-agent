"""v3.32 平台后台实测（开发报告阶段 A）：三份实测样稿 + 绑定交付快照的逐项记录 + 两平台对照报告。

- 样稿只用程序生成的测试图（带序号条纹，横竖尺寸不同，便于核对顺序与裁切），不含个人资料。
- 每条记录绑定一次交付（复制或导出）的快照：记的是“这一份包在后台和手机上的表现”，平台稿之后再改不影响记录。
- 结果分“后台编辑/预览”和“手机最终效果”两格；没做的保持“未验”，不能计为通过。
- 返工只记数量（用时、重选图片、重新裁切、后台改字次数）和作者写的说明，用来回答
  “哪些内容能直接复用，哪些仍需要作者返工”。
"""
from __future__ import annotations

import io
import json
import re
from typing import Any

from ..documents.schema import DocumentError, block_id
from ..domain.types import new_id, now_iso
from . import platforms

STAGES = (('backend', '后台编辑/预览'), ('phone', '手机最终效果'))
RESULTS = {'untested': '未验', 'pass': '可直接用', 'partial': '需要小改', 'fail': '需要返工'}
COMMON_ITEMS = [
    ('F01', '标题粘贴后完整，没有被截断'),
    ('F02', '正文/作品描述粘贴后分段与换行保留'),
    ('F03', '列表符号、引号、数字等字符显示正常'),
    ('F04', '话题被识别为可点击话题'),
    ('F05', '按编号上传后图片顺序正确'),
    ('F06', '封面是第 1 张，显示符合预期'),
    ('F07', '裁切副本没有被平台再次裁切'),
    ('F08', '图片清晰度可接受（没有明显二次压缩）'),
    ('F09', '后台登录的账号与别名一致'),
    ('F10', '超出建议字数/图数时的后台实际限制（写在说明里）'),
]
DOUYIN_ITEMS = [('F11', '逐图说明贴进描述后可读')]
NUMBERS = {'minutes': ('实际用时（分钟）', 600), 'reselected_images': ('重选图片（张）', 99),
           'recropped_images': ('重新裁切（张）', 99), 'text_edits': ('后台改字（处）', 99)}
ENVIRONMENT = ('os', 'browser', 'phone', 'app')
NOTE_MAX, NOTES_MAX, ENV_MAX = 300, 1000, 120


def items_for(platform: str) -> list[tuple[str, str]]:
    return COMMON_ITEMS + (DOUYIN_ITEMS if platform == 'douyin' else [])


def _empty(platform: str) -> dict:
    return {code: {stage: 'untested' for stage, _ in STAGES} | {'note': ''} for code, _ in items_for(platform)}


def _cell(text: str) -> str:
    return re.sub(r'\s+', ' ', re.sub(r'[|\n]+', ' ', text or '')).strip()


# ------------------------------------------------------------------ 样稿
def _photo(index: int, size: tuple[int, int]) -> bytes:
    """测试图：index 条竖条表示序号（不依赖字体），四周边框便于看出是否被裁切。"""
    from PIL import Image, ImageDraw
    palette = [(46, 125, 50), (21, 101, 192), (198, 40, 40), (239, 108, 0), (106, 27, 154), (0, 131, 143)]
    color = palette[(index - 1) % len(palette)]
    width, height = size
    image = Image.new('RGB', size, (248, 246, 240))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, width - 1, height - 1), outline=color, width=max(8, width // 60))
    bar = max(12, width // 30)
    for n in range(index):
        x = width // 10 + n * bar * 2
        draw.rectangle((x, height // 6, x + bar, height - height // 6), fill=color)
    # 四角小方块：被裁掉哪一边一眼可见。
    for x, y in ((0, 0), (width - 60, 0), (0, height - 60), (width - 60, height - 60)):
        draw.rectangle((x, y, x + 59, y + 59), fill=(17, 24, 39))
    buffer = io.BytesIO()
    image.save(buffer, 'JPEG', quality=90)
    return buffer.getvalue()


def _p(text: str) -> dict:
    return {'type': 'paragraph', 'attrs': {'id': block_id()}, 'content': [{'type': 'text', 'text': text}]}


def _h(text: str) -> dict:
    return {'type': 'heading', 'attrs': {'id': block_id(), 'level': 2}, 'content': [{'type': 'text', 'text': text}]}


def _img(resource_id: str, caption: str) -> dict:
    return {'type': 'articleImage', 'attrs': {'id': block_id(), 'resourceId': resource_id, 'caption': caption}}


def _list(*items: str, ordered: bool = False) -> dict:
    return {'type': 'orderedList' if ordered else 'bulletList', 'attrs': {'id': block_id()},
            'content': [{'type': 'listItem', 'content': [_p(item)]} for item in items]}


def sample_contents(images: list[str]) -> list[tuple[str, str, dict]]:
    """三份实测样稿：(kind, 标题, 内容)。images 为 6 张已入库测试图。"""
    tutorial = [
        _p('阳台上的迷迭香长得太挤，这周末给它换了个大一号的盆。整个过程四步，第一次做也不难。'),
        _h('准备材料'), _list('陶盆一个（比原盆大一圈）', '营养土与少量碎石', '剪刀、小铲子'),
        _img(images[0], '换盆前：根已经从盆底钻出来'), _p('先把旧盆浸水半小时，土团更容易整块脱出。'),
        _img(images[1], '根系：抖掉旧土，剪掉发黑的根'), _p('轻轻抖落旧土，用剪刀剪掉发黑、发软的根。'),
        _img(images[2], '操作：先铺碎石再填土'), _p('新盆底部铺一层碎石，放入植株后四周填土，轻压固定。'),
        _img(images[3], '成品：一周后冒出新叶'), _p('换盆后第三天再浇透水，放在散光处缓苗，一周后就冒新叶了。'),
        _p('心得：换盆别选在正午，动作轻一点，根少受伤恢复就快。'),
    ]
    longform_parts = []
    topics = ['为什么想记录阳台', '第一年踩过的坑', '光照比肥料重要', '浇水的节奏', '病虫害怎么早发现', '给新手的三条建议']
    for n, topic in enumerate(topics, start=1):
        longform_parts.append(_h(f'{n}. {topic}'))
        longform_parts.append(_p(f'这一部分写的是“{topic}”。' + '阳台种植最难的不是技术，而是持续观察：每天看一眼叶子的颜色、土的干湿和新芽的方向，'
                                 '很多问题在变严重之前就能发现。这段文字用来测试长正文在后台的分段、换行与字数限制。' * 2))
    longform = longform_parts + [_p('（纯文字长稿：没有图片，用来测试“没有图片时的提示”和超长正文的处理。）')]
    table = ('<table><thead><tr><th>植物</th><th>浇水间隔</th><th>光照</th></tr></thead>'
             '<tbody><tr><td>迷迭香</td><td>5–7 天</td><td>全日照</td></tr><tr><td>薄荷</td><td>2–3 天</td><td>散光</td></tr></tbody></table>')
    mixed = [
        _p('这篇混排稿用来测试表格、代码、引用、未配图图位和多图并排在平台稿里的转换。'),
        {'type': 'rawHtml', 'attrs': {'id': block_id(), 'html': table, 'reason': '表格'}},
        {'type': 'blockquote', 'attrs': {'id': block_id()}, 'content': [_p('见干见湿，是浇水最朴素的原则。')]},
        {'type': 'codeBlock', 'attrs': {'id': block_id()}, 'content': [{'type': 'text', 'text': 'if 土表干燥: 浇透()\nelse: 等一天()'}]},
        {'type': 'imageGroup', 'attrs': {'id': block_id(), 'columns': 2, 'caption': '并排：薄荷与迷迭香',
                                         'images': [{'resourceId': images[4], 'caption': '薄荷'}, {'resourceId': images[5], 'caption': '迷迭香'}]}},
        {'type': 'imageSlot', 'attrs': {'id': block_id(), 'figureNo': 3, 'caption': '一个还没配图的图位', 'kind': '照片'}},
        _list('第一步：观察', '第二步：记录', '第三步：调整', ordered=True),
        _p('结尾：混排稿里的表格和代码会转成文字或在说明里提示，不会被静默丢掉。'),
    ]
    style = {'theme': 'clean'}
    return [
        ('tutorial', '阳台迷迭香换盆四步（平台实测·四图教程）',
         {'schema': 1, 'doc': {'type': 'doc', 'content': tutorial}, 'style': style,
          'info': {'summary': '迷迭香换盆四步：浸水、修根、铺石填土、缓苗。', 'coverResourceId': images[3]}}),
        ('longform', '阳台种植一年记（平台实测·纯文字长稿）', {'schema': 1, 'doc': {'type': 'doc', 'content': longform}, 'style': style}),
        ('mixed', '浇水节奏对照（平台实测·混排稿）', {'schema': 1, 'doc': {'type': 'doc', 'content': mixed}, 'style': style}),
    ]


class FieldTests:
    def __init__(self, channel_service: Any):
        self.channels = channel_service
        self.documents = channel_service.documents
        self.store = channel_service.store
        self.conn = channel_service.conn
        self.account_id = channel_service.account_id

    # ------------------------------------------------------------ 样稿
    def samples_create(self, params: dict) -> dict:
        sizes = [(1200, 900), (900, 1200), (1080, 1080), (1600, 900), (1000, 1000), (800, 1200)]
        images = [self.documents.import_image_bytes(_photo(n, size), f'平台实测图{n}', {'kind': 'file', 'original_name': f'platform-test-{n}.jpg'})
                  ['resource_id'] for n, size in enumerate(sizes, start=1)]
        created = []
        for kind, title, content in sample_contents(images):
            document = self.documents.docs.create(title=title, content=content, origin='blank', series='平台实测',
                                                  meta={'source_label': '平台实测样稿', 'platform_sample': {'kind': kind, 'created_at': now_iso()}},
                                                  note='平台实测样稿')
            created.append({'document_id': document['document_id'], 'kind': kind, 'title': title})
        return {'documents': created}

    # ------------------------------------------------------------ 记录
    def _row(self, record_id: Any) -> dict:
        row = self.conn.execute('SELECT * FROM platform_field_tests WHERE record_id=? AND account_id=?',
                                (record_id, self.account_id)).fetchone() if isinstance(record_id, str) else None
        if not row:
            raise DocumentError('当前工作区没有这条实测记录')
        value = dict(row)
        for key in ('snapshot', 'items', 'numbers', 'environment'):
            value[key] = json.loads(value.pop(key + '_json') or '{}')
        return value

    def _view(self, row: dict) -> dict:
        items = _empty(row['platform']) | row['items']
        public = {k: v for k, v in row.items() if k != 'account_id'}
        public['items'] = [{'code': code, 'label': label, **items[code]} for code, label in items_for(row['platform'])]
        public['stages'] = [{'key': k, 'label': v} for k, v in STAGES]
        public['results'] = RESULTS
        public['number_fields'] = [{'key': k, 'label': v[0], 'max': v[1]} for k, v in NUMBERS.items()]
        cells = [item[s] for item in public['items'] for s, _ in STAGES]
        public['progress'] = {'done': sum(1 for c in cells if c != 'untested'), 'total': len(cells)}
        return public

    def list(self, params: dict) -> list[dict]:
        draft = self.channels._row(params.get('draft_id'))
        rows = self.conn.execute('SELECT record_id FROM platform_field_tests WHERE account_id=? AND draft_id=?'
                                 ' ORDER BY created_at DESC, rowid DESC LIMIT 20', (self.account_id, draft['draft_id'])).fetchall()
        return [self._view(self._row(r['record_id'])) for r in rows]

    def create(self, params: dict) -> dict:
        with self.store.transaction():
            draft = self.channels._row(params.get('draft_id'))
            query = 'SELECT * FROM platform_deliveries WHERE account_id=? AND draft_id=?'
            args: list = [self.account_id, draft['draft_id']]
            delivery_id = params.get('delivery_id')
            if 'delivery_id' in params:
                if not isinstance(delivery_id, str) or not delivery_id:
                    raise DocumentError('请选择有效的交付记录')
                query += ' AND delivery_id=?'
                args.append(delivery_id)
            delivery = self.conn.execute(query + ' ORDER BY created_at DESC, rowid DESC LIMIT 1', args).fetchone()
            if not delivery:
                raise DocumentError('交付记录与平台稿不一致' if delivery_id else '请先复制文案或导出图文包，再记录这一份在后台的表现')
            if delivery_id:
                existing = self.conn.execute(
                    'SELECT record_id FROM platform_field_tests WHERE account_id=? AND draft_id=? AND delivery_id=?'
                    ' ORDER BY created_at DESC, rowid DESC LIMIT 1', (self.account_id, draft['draft_id'], delivery_id)).fetchone()
                if existing:
                    return self._view(self._row(existing['record_id']))
            snap = json.loads(delivery['snapshot_json'])
            snapshot = {'delivery_kind': delivery['kind'], 'delivered_at': delivery['created_at'], 'fingerprint': delivery['fingerprint'],
                        'draft_revision': delivery['draft_revision'], 'channel_name': snap.get('channel_name', ''),
                        'title': snap.get('title', ''), 'title_chars': len(snap.get('title', '')),
                        'body_chars': len(snap.get('body', '')), 'topics': len(snap.get('topics') or []), 'images': len(snap.get('images') or []),
                        'cropped': sum(1 for i in snap.get('images') or [] if i.get('aspect') != 'original'),
                        'rules_version': snap.get('rules_version', '')}
            record_id = new_id('pft')
            now = now_iso()
            self.conn.execute('INSERT INTO platform_field_tests VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                              (record_id, self.account_id, draft['document_id'], draft['draft_id'], draft['platform'],
                               delivery['channel_id'], delivery['delivery_id'], json.dumps(snapshot, ensure_ascii=False),
                               json.dumps(_empty(draft['platform']), ensure_ascii=False), '{}', '{}', '', now, now))
        return self._view(self._row(record_id))

    def save(self, params: dict) -> dict:
        with self.store.transaction():
            row = self._row(params.get('record_id'))
            items = _empty(row['platform']) | row['items']
            updates = params.get('items') or {}
            if not isinstance(updates, dict):
                raise DocumentError('记录格式无效')
            for code, value in updates.items():
                if code not in items or not isinstance(value, dict):
                    raise DocumentError('记录里有未知的实测项')
                for stage, _ in STAGES:
                    if stage in value:
                        if value[stage] not in RESULTS:
                            raise DocumentError('结果只能是：' + '、'.join(RESULTS.values()))
                        items[code][stage] = value[stage]
                if 'note' in value:
                    if not isinstance(value['note'], str) or len(value['note']) > NOTE_MAX:
                        raise DocumentError(f'每项说明最多 {NOTE_MAX} 字')
                    items[code]['note'] = value['note'].strip()
            numbers = dict(row['numbers'])
            for key, value in (params.get('numbers') or {}).items():
                if key not in NUMBERS:
                    raise DocumentError('未知的返工统计项')
                if value is None:
                    numbers.pop(key, None)
                    continue
                if type(value) is not int or not 0 <= value <= NUMBERS[key][1]:
                    raise DocumentError(f'{NUMBERS[key][0]}需为 0–{NUMBERS[key][1]} 的整数')
                numbers[key] = value
            environment = dict(row['environment'])
            for key, value in (params.get('environment') or {}).items():
                if key not in ENVIRONMENT or not isinstance(value, str) or len(value) > ENV_MAX:
                    raise DocumentError(f'环境信息每项最多 {ENV_MAX} 字')
                environment[key] = value.strip()
            notes = row['notes']
            if 'notes' in params:
                if not isinstance(params['notes'], str) or len(params['notes']) > NOTES_MAX:
                    raise DocumentError(f'总体说明最多 {NOTES_MAX} 字')
                notes = params['notes'].strip()
            self.conn.execute('UPDATE platform_field_tests SET items_json=?, numbers_json=?, environment_json=?, notes=?, updated_at=?'
                              ' WHERE record_id=? AND account_id=?',
                              (json.dumps(items, ensure_ascii=False), json.dumps(numbers), json.dumps(environment, ensure_ascii=False),
                               notes, now_iso(), row['record_id'], self.account_id))
        return self._view(self._row(row['record_id']))

    # ------------------------------------------------------------ 报告
    def _record_lines(self, view: dict) -> list[str]:
        label = platforms.get(view['platform']).label
        snap, env, nums = view['snapshot'], view['environment'], view['numbers']
        lines = [f"## {label} · {snap['channel_name']}（{'导出图文包' if snap['delivery_kind'] == 'export' else '复制文案'} {snap['delivered_at'][:16]}）", '',
                 f"- 交付 ID：{view['delivery_id']} · 实测 ID：{view['record_id']}",
                 f"- 快照：第 {snap['draft_revision']} 版稿，指纹 {snap['fingerprint'][:12]}；标题 {snap['title_chars']} 字、"
                 f"{'作品描述' if view['platform'] == 'douyin' else '正文'} {snap['body_chars']} 字、话题 {snap['topics']} 个、"
                 f"图片 {snap['images']} 张（裁切 {snap['cropped']} 张）；规则 {snap['rules_version']}",
                 f"- 环境：系统 {env.get('os') or '（未填）'} / 浏览器 {env.get('browser') or '（未填）'} / "
                 f"手机 {env.get('phone') or '（未填）'} / App {env.get('app') or '（未填）'}",
                 '- 返工：' + '，'.join(f"{NUMBERS[k][0]} {nums[k] if k in nums else '（未填）'}" for k in NUMBERS), '',
                 '| 编号 | 实测项 | ' + ' | '.join(l for _, l in STAGES) + ' | 说明 |', '|---|---|---|---|---|']
        for item in view['items']:
            lines.append(f"| {item['code']} | {item['label']} | " + ' | '.join(RESULTS[item[s]] for s, _ in STAGES) + f" | {_cell(item['note'])} |")
        if view['notes']:
            lines += ['', '总体说明：' + _cell(view['notes'])]
        return lines

    def report(self, params: dict) -> dict:
        """单条记录（record_id）或同一篇文章各平台最近一条记录的对照（document_id）。"""
        if params.get('record_id'):
            views = [self._view(self._row(params['record_id']))]
            document_id = views[0]['document_id']
        else:
            document_id = self.documents._id(params)
            rows = self.conn.execute('SELECT record_id, draft_id FROM platform_field_tests WHERE account_id=? AND document_id=?'
                                     ' ORDER BY created_at DESC, rowid DESC', (self.account_id, document_id)).fetchall()
            latest: dict[str, str] = {}
            for row in rows:  # 每份平台稿取最近一条
                latest.setdefault(row['draft_id'], row['record_id'])
            order = list(platforms.SPECS)  # 列顺序固定：小红书、抖音，再按账号别名
            views = sorted((self._view(self._row(r)) for r in latest.values()),
                           key=lambda v: (order.index(v['platform']) if v['platform'] in order else 99, v['snapshot']['channel_name']))
            if not views:
                raise DocumentError('这篇文章还没有平台实测记录')
        document = self.documents.docs._row(document_id)
        lines = [f"# 平台后台实测：{document['title']}", '', f'- 生成时间：{now_iso()}',
                 '- “未验”表示没有执行，不能计为可直接用；返工数量由作者填写。', '']
        reuse, rework = [], []
        if len(views) > 1:
            lines += ['## 对照', '', '| 编号 | 实测项 | ' + ' | '.join(
                f"{platforms.get(v['platform']).label}·{v['snapshot']['channel_name']}" for v in views) + ' |',
                      '|---|---|' + '---|' * len(views)]
            codes = list(dict.fromkeys(item['code'] for v in views for item in v['items']))
            labels = {item['code']: item['label'] for v in views for item in v['items']}
            for code in codes:
                cells = []
                for view in views:
                    item = next((i for i in view['items'] if i['code'] == code), None)
                    cells.append('—' if item is None else ' / '.join(RESULTS[item[s]] for s, _ in STAGES))
                lines.append(f'| {code} | {labels[code]} | ' + ' | '.join(cells) + ' |')
            lines.append('')
        for view in views:
            label = platforms.get(view['platform']).label
            for item in view['items']:
                results = [item[s] for s, _ in STAGES]
                if 'fail' in results or 'partial' in results:
                    rework.append(f"{label}·{item['code']} {item['label']}" + (f"：{_cell(item['note'])}" if item['note'] else ''))
        codes_all = {item['code'] for v in views for item in v['items']}
        for code in sorted(codes_all):
            items = [next((i for i in v['items'] if i['code'] == code), None) for v in views]
            if all(i is not None and all(i[s] == 'pass' for s, _ in STAGES) for i in items):
                reuse.append(f"{code} {items[0]['label']}")
        lines += ['## 结论（按记录自动归纳）', '', '可直接复用（所有平台两阶段都“可直接用”）：']
        lines += [f'- {r}' for r in reuse] or ['- （暂无）']
        lines += ['', '需要小改或返工：']
        lines += [f'- {r}' for r in rework] or ['- （暂无）']
        lines.append('')
        for view in views:
            lines += self._record_lines(view) + ['']
        lines.append('> 报告由应用在本机生成；是否分享由作者决定。')
        return {'markdown': '\n'.join(lines) + '\n', 'records': len(views), 'reuse': reuse, 'rework': rework}

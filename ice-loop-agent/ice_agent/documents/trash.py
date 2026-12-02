"""Read the exact deletion scope and preservation reason without fetching article bodies."""
from ..domain.types import sha256_json
from .schema import DocumentError

# Shared by the trash list, review and final write transaction. IN subqueries are
# scoped once per workspace, including when clearing a large bin.
REASON_SQL = """
CASE
 WHEN d.lifecycle!='trashed' THEN '只能永久删除回收站里的文章'
 WHEN d.document_id IN (SELECT document_id FROM douyin_handoffs WHERE account_id=:account AND status='published')
   THEN '抖音平台已确认发布，保留作品及交付凭证'
 WHEN d.document_id IN (SELECT document_id FROM douyin_handoffs WHERE account_id=:account AND status NOT IN ('cancelled','expired','published'))
   THEN '抖音交接还在进行或待核对，恢复文章后可查看原操作'
 WHEN d.generation_state='running' THEN 'AI 初稿还在生成'
 WHEN d.document_id IN (SELECT document_id FROM publication_records WHERE account_id=:account AND state='active')
   THEN '已登记发布，保留发布记录；如确需删除，请先在发布记录里撤回登记'
 WHEN d.document_id IN (SELECT document_id FROM platform_publications WHERE account_id=:account AND state='active')
   THEN '已登记平台作品，保留作品记录；如确需删除，请先在平台稿里撤回登记'
 WHEN d.document_id IN (SELECT document_id FROM document_proposals WHERE account_id=:account AND status='generating')
   THEN 'AI 助手还在生成修改建议'
 WHEN d.document_id IN (SELECT document_id FROM platform_proposals WHERE account_id=:account AND status='generating')
   THEN '平台稿还在生成改编建议'
 ELSE '' END
"""


def deletion_plan(conn, account_id, params):
    all_trashed = params.get('all_trashed') is True
    bindings = {'account': account_id}
    ids = None
    if all_trashed:
        if 'document_ids' in params:
            raise DocumentError('请选择清空回收站或删除指定文章')
        scope = "d.lifecycle='trashed'"
    else:
        ids = params.get('document_ids')
        if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
            raise DocumentError('请先选择要永久删除的文章')
        ids = list(dict.fromkeys(ids))
        if len(ids) > 200:
            raise DocumentError('一次最多永久删除 200 篇')
        names = {f'id{i}': value for i, value in enumerate(ids)}
        scope = 'd.document_id IN (' + ','.join(':' + name for name in names) + ')'
        bindings.update(names)
    rows = conn.execute(f"""
        SELECT d.document_id, d.title, d.trashed_at, d.head_version_id, w.revision, {REASON_SQL} AS reason
        FROM documents d JOIN document_working w ON w.document_id=d.document_id
        WHERE d.account_id=:account AND {scope} ORDER BY d.trashed_at, d.document_id
    """, bindings).fetchall()
    if ids is not None:
        indexed = {row['document_id']: row for row in rows}
        if len(indexed) != len(ids):
            raise DocumentError('文章不存在或不属于当前公众号，请重新核对清单')
        rows = [indexed[i] for i in ids]
    digest = sha256_json([account_id, all_trashed, [tuple(row) for row in rows]])
    return {'plan_id': digest, 'items': [{key: row[key] for key in ('document_id', 'title', 'reason')} for row in rows]}

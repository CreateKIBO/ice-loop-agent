"""Read delivery evidence from frozen platform snapshots for the document versions panel."""
from .schema import DocumentError

PAGE_SIZE = 20

# Several manual registrations can reference one delivery. Count them before joining
# so that neither a withdrawal nor a second work duplicates the delivery itself.
_REGISTRATIONS = """
WITH registrations AS (
    SELECT delivery_id, count(*) FILTER (WHERE state='active') AS active,
           count(*) FILTER (WHERE state='withdrawn') AS withdrawn
    FROM platform_publications WHERE account_id=:account AND document_id=:document
    GROUP BY delivery_id
)
"""
_JOINS = """
LEFT JOIN registrations r ON r.delivery_id=x.delivery_id
LEFT JOIN douyin_handoffs h ON x.platform='douyin' AND h.account_id=x.account_id
    AND h.document_id=x.document_id AND h.draft_id=x.draft_id
    AND h.channel_id=x.channel_id AND h.fingerprint=x.fingerprint AND h.delivery_id=x.delivery_id
"""


def uses_by_version(conn, account_id, document_id):
    sql = _REGISTRATIONS + """, channels AS (
        SELECT x.source_version_id, x.platform, x.channel_id, max(x.rowid) AS latest,
               count(*) AS deliveries, max(coalesce(r.active, 0)>0) AS published,
               max(h.status='published') AS confirmed
        FROM platform_deliveries x """ + _JOINS + """
        WHERE x.account_id=:account AND x.document_id=:document
        GROUP BY x.source_version_id, x.platform, x.channel_id
    )
    SELECT c.*, json_extract(x.snapshot_json, '$.channel_name') AS channel_name
    FROM channels c JOIN platform_deliveries x ON x.rowid=c.latest ORDER BY c.latest DESC
    """
    uses = {}
    for row in conn.execute(sql, {'account': account_id, 'document': document_id}):
        uses.setdefault(row['source_version_id'], []).append({
            'platform': row['platform'], 'channel_id': row['channel_id'], 'channel_name': row['channel_name'] or '',
            'deliveries': row['deliveries'], 'published': bool(row['published']), 'platform_confirmed': bool(row['confirmed']),
        })
    return uses


def version_deliveries(conn, account_id, document_id, version_id, before):
    if not isinstance(version_id, str) or not conn.execute(
        'SELECT 1 FROM document_versions WHERE account_id=? AND document_id=? AND version_id=?',
        (account_id, document_id, version_id)
    ).fetchone():
        raise DocumentError('版本不存在或属于其他文章')
    params = {'account': account_id, 'document': document_id, 'version': version_id, 'limit': PAGE_SIZE + 1}
    scope = 'x.account_id=:account AND x.document_id=:document AND x.source_version_id=:version'
    if before is not None:
        cursor = conn.execute('SELECT x.rowid FROM platform_deliveries x WHERE ' + scope + ' AND x.delivery_id=:id',
                              {**params, 'id': before}).fetchone() if isinstance(before, str) else None
        if not cursor:
            raise DocumentError('交付分页位置无效，请重新展开版本')
        params['before'] = cursor[0]
        scope += ' AND x.rowid<:before'
    sql = _REGISTRATIONS + """
        SELECT x.delivery_id, x.draft_id, x.draft_revision, x.channel_id, x.platform, x.kind, x.created_at,
               x.destination, x.fingerprint, json_extract(x.snapshot_json, '$.title') AS title,
               json_extract(x.snapshot_json, '$.channel_name') AS channel_name,
               coalesce(r.active,0) AS registered, coalesce(r.withdrawn,0) AS withdrawn,
               h.status AS handoff_status, h.work_id
        FROM platform_deliveries x """ + _JOINS + ' WHERE ' + scope + ' ORDER BY x.rowid DESC LIMIT :limit'
    rows = conn.execute(sql, params).fetchall()
    return {'items': [dict(row) for row in rows[:PAGE_SIZE]],
            'next_cursor': rows[PAGE_SIZE - 1]['delivery_id'] if len(rows) > PAGE_SIZE else None}

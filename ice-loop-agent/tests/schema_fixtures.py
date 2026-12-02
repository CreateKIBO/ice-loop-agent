"""Explicit synthetic old stores for migration acceptance; never use on user data."""
def downgrade_to_19(db):
    version=db.execute('PRAGMA user_version').fetchone()[0]
    if version!=37:
        raise AssertionError('Synthetic schema fixture must be reviewed when latest schema changes')
    db.execute('DELETE FROM schema_migrations WHERE version IN (36,37)')
    db.execute('DROP TABLE douyin_handoffs')
    db.execute('DELETE FROM schema_migrations WHERE version=35')
    db.execute('DROP TABLE platform_rule_overrides')
    db.execute('DELETE FROM schema_migrations WHERE version=34')
    db.execute('DROP TABLE platform_field_tests')
    db.execute('DELETE FROM schema_migrations WHERE version=33')
    db.execute('DROP TABLE platform_proposals')
    db.execute('DELETE FROM schema_migrations WHERE version=32')
    for table in ('platform_publications', 'platform_deliveries', 'platform_drafts', 'channel_accounts'):
        db.execute(f'DROP TABLE {table}')
    db.execute('DELETE FROM schema_migrations WHERE version=31')
    db.execute('DROP TABLE wechat_draft_groups')
    db.execute('DELETE FROM schema_migrations WHERE version=30')
    for table in ('wechat_operations', 'wechat_drafts', 'wechat_assets', 'wechat_config'):
        db.execute(f'DROP TABLE {table}')
    db.execute('DELETE FROM schema_migrations WHERE version=29')
    db.execute('DROP TABLE writing_skill_files')
    db.execute('DELETE FROM schema_migrations WHERE version=28')
    db.execute('DROP TABLE conversation_skill_bindings')
    db.execute('DELETE FROM schema_migrations WHERE version=27')
    db.execute('DROP TABLE writing_skill_versions')
    db.execute('DELETE FROM schema_migrations WHERE version=26')
    db.execute('DROP TABLE trial_events')
    db.execute('DROP TABLE trial_sessions')
    db.execute('DELETE FROM schema_migrations WHERE version=25')
    db.execute('DROP TABLE document_proposals')
    db.execute('DELETE FROM schema_migrations WHERE version=24')
    for table in ('publication_records','bookmark_seeds','bookmarks','document_deliveries','document_import_originals',
                  'document_versions','document_working','documents'):
        db.execute(f'DROP TABLE {table}')
    db.execute('DELETE FROM schema_migrations WHERE version=23')
    db.execute('DROP TABLE writing_skill_settings')
    db.execute('DELETE FROM schema_migrations WHERE version=22')
    db.execute('DROP TABLE creative_send_receipts')
    db.execute('DELETE FROM schema_migrations WHERE version=21')
    db.execute('DROP TABLE proposal_decision_drafts')
    db.execute('DELETE FROM schema_migrations WHERE version=20')
    db.execute('PRAGMA user_version=19')

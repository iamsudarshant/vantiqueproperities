-- 012_pipeline_orchestrator.sql
-- Pipeline orchestrator core (apps/web/src/lib/pipeline, docs/PIPELINE.md).
-- pipeline_jobs.source is a foreign key to source_registry, so the two agents that work only on our own
-- database (C = entity resolver, Q = QA & reconciliation) need a registry row of their own. They make no
-- network requests, so their access is 'automated'.
-- INSERT IGNORE: never overrides an access decision a human has already recorded for these codes.

INSERT IGNORE INTO source_registry (code, name, base_url, agent, access, notes, last_checked_at) VALUES
('internal_entity_resolver', 'Entity resolver (internal: promoters, builder groups)', NULL, 'C', 'automated',
 'Works on rows already in the database (developers, promoter_projects, developer_groups). No network access.', UTC_TIMESTAMP()),
('internal_qa', 'QA & reconciliation (internal: validation rules, completeness score)', NULL, 'Q', 'automated',
 'Works on rows already in the database (project_quality, conflict_log). No network access.', UTC_TIMESTAMP());

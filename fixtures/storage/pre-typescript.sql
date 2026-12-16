-- Frozen pre-transition schema and synthetic durable rows; independent of Store.
CREATE TABLE bindings(project TEXT, persona TEXT, session TEXT, thread TEXT, PRIMARY KEY(project,persona));
CREATE TABLE jobs(id TEXT PRIMARY KEY, project TEXT, persona TEXT, session TEXT, thread TEXT, content TEXT, state TEXT, created TEXT, result TEXT, error TEXT);
CREATE TABLE outbox(id TEXT PRIMARY KEY, project TEXT, persona TEXT, session TEXT, thread TEXT, kind TEXT, body TEXT, state TEXT, created TEXT, receipt TEXT, error TEXT, answer TEXT);
INSERT INTO bindings VALUES('/project','mira','original','00000000-0000-0000-0000-000000000001');
INSERT INTO bindings VALUES('/project','mira-clone','clone','00000000-0000-0000-0000-000000000001');
INSERT INTO jobs VALUES('historical-job','/project','mira','original','00000000-0000-0000-0000-000000000003','[{"type":"text","text":"historical input"}]','completed','2020-01-01T00:00:00.000000+00:00','{"response":"historical output","stopReason":"end_turn"}',NULL);
INSERT INTO outbox VALUES('historical-report','/project','mira','original','00000000-0000-0000-0000-000000000003','status','historical output','queued','2020-01-01T00:00:00.000000+00:00','historical-receipt',NULL,NULL);

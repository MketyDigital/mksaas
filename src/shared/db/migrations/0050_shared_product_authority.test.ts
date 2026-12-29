/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

const forward = readFileSync('src/shared/db/migrations/0050_shared_product_authority.sql', 'utf8');
const rollback = readFileSync('src/shared/db/rollback/0050_shared_product_authority.sql', 'utf8');

it('preserves legacy agents and contracts when applying and rolling back shared product authority', async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE SCHEMA saas_template;
      SET search_path TO saas_template, public;
      CREATE TABLE tenants (id uuid PRIMARY KEY);
      CREATE TABLE agents (id uuid PRIMARY KEY, project_id uuid NOT NULL, instructions text);
      CREATE TABLE agent_versions (agent_id uuid REFERENCES agents(id), version int);
      CREATE TABLE agent_runs (agent_id uuid REFERENCES agents(id), status text);
      CREATE TABLE agent_knowledge (agent_id uuid REFERENCES agents(id), document_id uuid);
      CREATE TABLE billing_plans (id uuid PRIMARY KEY, key text UNIQUE);
      INSERT INTO tenants VALUES ('00000000-0000-4000-8000-000000000001');
      INSERT INTO agents VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003', 'Existing instructions');
      INSERT INTO agent_versions VALUES ('00000000-0000-4000-8000-000000000002', 7);
      INSERT INTO agent_runs VALUES ('00000000-0000-4000-8000-000000000002', 'completed');
      INSERT INTO agent_knowledge VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004');
      INSERT INTO billing_plans VALUES ('00000000-0000-4000-8000-000000000005', 'enterprise-ai-contract-00000000-0000-4000-8000-000000000001');
    `);
    const legacy = `SELECT agents.id, project_id, instructions, version, status, document_id, billing_plans.key
      FROM agents JOIN agent_versions ON agents.id = agent_versions.agent_id
      JOIN agent_runs ON agents.id = agent_runs.agent_id
      JOIN agent_knowledge ON agents.id = agent_knowledge.agent_id
      CROSS JOIN billing_plans`;
    const original = (await database.query(legacy)).rows;
    expect(original).toHaveLength(1);
    await database.exec(forward);
    expect((await database.query('SELECT owner_product FROM agents')).rows).toEqual([
      { owner_product: 'enterprise-ai' },
    ]);
    await expect(database.exec("UPDATE agents SET owner_product = 'studio'")).rejects.toThrow();
    const insert = `INSERT INTO product_engagements (tenant_id, product_key, engagement_key)
      VALUES ('00000000-0000-4000-8000-000000000001', $1, 'primary')`;
    await database.query(insert, ['enterprise-ai']);
    await database.query(insert, ['studio']);
    await expect(database.query(insert, ['studio'])).rejects.toThrow();
    await expect(database.query(insert, ['factsport-tv'])).rejects.toThrow();
    expect((await database.query(legacy)).rows).toEqual(original);
    await expect(database.exec(rollback)).rejects.toThrow('recorded engagements');
    expect((await database.query('SELECT product_key FROM product_engagements')).rows).toHaveLength(2);
    await database.exec('DELETE FROM product_engagements');
    await database.exec(rollback);
    expect((await database.query(legacy)).rows).toEqual(original);
    await expect(database.query('SELECT owner_product FROM agents')).rejects.toThrow();
    await expect(database.query('SELECT id FROM product_engagements')).rejects.toThrow();
  } finally {
    await database.close();
  }
});

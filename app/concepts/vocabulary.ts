/**
 * The owner's written vocabulary across skills, memories, to-dos, the library
 * and docs, including library categories/collections. P9, ADR-0016.
 */
export type Vocabulary = { projects: string[]; tags: string[] };

export async function readVocabulary(
  db: D1Database,
  userId: string,
): Promise<Vocabulary> {
  // D1 refuses a compound SELECT of more than five terms, so the six
  // record tables are read as two compounds of three.
  const records = (column: string) => `
      SELECT ${column} FROM (
        SELECT ${column} FROM skills WHERE user_id = ?1 AND deleted_at IS NULL
        UNION ALL SELECT ${column} FROM memories WHERE user_id = ?1 AND deleted_at IS NULL
        UNION ALL SELECT ${column} FROM todos WHERE user_id = ?1
      )
      UNION ALL SELECT ${column} FROM (
        SELECT ${column} FROM assets WHERE user_id = ?1 AND archived_at IS NULL AND state = 'ready'
          AND (expires_at IS NULL OR expires_at > unixepoch())
        UNION ALL SELECT ${column} FROM sources WHERE user_id = ?1 AND archived_at IS NULL
        UNION ALL SELECT ${column} FROM docs WHERE user_id = ?1 AND archived_at IS NULL
      )`;
  const [projects, tags] = await db.batch<{ value: string }>([
    db
      .prepare(`SELECT project AS value FROM (${records("project")}
    ) WHERE project IS NOT NULL AND project <> '' GROUP BY project ORDER BY COUNT(*) DESC, project`)
      .bind(userId),
    db
      .prepare(`SELECT tag.value AS value FROM (${records("tags_json")}
    ) AS record, json_each(record.tags_json) AS tag
    WHERE tag.value <> '' GROUP BY tag.value ORDER BY COUNT(*) DESC, tag.value`)
      .bind(userId),
  ]);
  return {
    projects: projects.results.map((row) => row.value),
    tags: tags.results.map((row) => row.value),
  };
}

/**
 * The tags and projects written on to-dos alone, most used first: what the
 * Mac app's tag field and project picker offer (P9). Its grant reads to-dos,
 * not skills or memories, so their words stay out.
 */
export async function readTodoVocabulary(
  db: D1Database,
  userId: string,
): Promise<Vocabulary> {
  const [projects, tags] = await db.batch<{ value: string }>([
    db
      .prepare(
        `SELECT project AS value FROM todos
          WHERE user_id = ?1 AND project IS NOT NULL AND project <> ''
          GROUP BY project ORDER BY COUNT(*) DESC, project`,
      )
      .bind(userId),
    db
      .prepare(
        `SELECT tag.value AS value FROM todos, json_each(todos.tags_json) AS tag
          WHERE todos.user_id = ?1 AND tag.value <> ''
          GROUP BY tag.value ORDER BY COUNT(*) DESC, tag.value`,
      )
      .bind(userId),
  ]);
  return {
    projects: projects.results.map((row) => row.value),
    tags: tags.results.map((row) => row.value),
  };
}

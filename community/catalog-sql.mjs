const quote = value => "'" + value.replaceAll("'", "''") + "'";

// Compile the same literal SQL for existing installations, including their
// original CASE order. A singleton branch needs no CASE. Product names are
// validated before compilation and cannot contain SQLite GLOB metacharacters.
function clauses(products) {
  const match = p => "NEW.title GLOB " + quote(p.name + " · *");
  const [first, ...others] = products;
  const ids = products.map(p => quote(p.id)).join(",");
  const product = others.length
    ? "CASE " + others.map(p => "WHEN " + match(p) + " THEN " + quote(p.id)).join(" ") +
      " ELSE " + quote(first.id) + " END"
    : quote(first.id);
  return [
    ["product IN (" + ids + ",'both')", 1],
    ["product IN (" + ids + ")", 2],
    ["AND (" + products.map(match).join(" OR ") + ")", 1],
    [product + ", NEW.published_at", 1],
    ["s.product=" + product + ")", 1],
  ];
}

export function migration(sql, before, after) {
  const isSubscriber = sql.includes("ALTER TABLE changelog_subscriber");
  const from = clauses(before);
  const to = clauses(after);
  for (const [index, [literal, count]] of from.entries()) {
    if (isSubscriber !== (index === 0)) continue;
    if (sql.split(literal).length !== count + 1) throw Error("Unexpected catalog migration shape");
    sql = sql.replaceAll(literal, () => to[index][0]);
  }
  return sql;
}

// This is an explicit install step, separate from a web build or deployment.
// An omitted board is never deleted, and the original workspace owns its rows.
export function categorySeed(categories) {
  return categories.map(({ id, name }, index) =>
    "INSERT INTO board(workspace_id,id,name,position) VALUES('default'," +
    quote(id) + "," + quote(name) + "," + index + ") ON CONFLICT(id) DO NOTHING;\n").join("");
}

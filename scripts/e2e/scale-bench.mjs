import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const API1_URL = (process.env.API1_URL ?? "http://127.0.0.1:18081").replace(/\/+$/, "");
const API2_URL = (process.env.API2_URL ?? "http://127.0.0.1:18082").replace(/\/+$/, "");
const LB_URL = (process.env.LB_URL ?? "http://127.0.0.1:18083").replace(/\/+$/, "");
const FILE_COUNT = Number(process.env.FILE_COUNT ?? "5000");
const CONCURRENCY = Number(process.env.CONCURRENCY ?? "48");
const COMPOSE_FILE = process.env.COMPOSE_FILE ?? path.join(scriptDir, "docker-compose.scale.yml");
const FOLDER_COUNT = 50;
const DEEP_TARGET_PATH = "/deep/l1/l2/l3/l4/l5/target.txt";
const OPS_PER_WORKER = 8;

assert.ok(Number.isInteger(FILE_COUNT) && FILE_COUNT >= FOLDER_COUNT, "FILE_COUNT must be an integer >= 50");
assert.ok(Number.isInteger(CONCURRENCY) && CONCURRENCY >= 2, "CONCURRENCY must be an integer >= 2");

const psqlArgs = [
  "compose",
  "-f",
  COMPOSE_FILE,
  "exec",
  "-T",
  "postgres",
  "psql",
  "-U",
  "supadrive",
  "-d",
  "supadrive",
  "-v",
  "ON_ERROR_STOP=1",
  "-tA",
];

function runPsql(sql) {
  return execFileSync("docker", psqlArgs, { input: sql, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
}

function sqlLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function requestJson(url, { token, json, headers, ...options } = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: response.status, body };
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function summarize(values) {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
  };
}

function fmtMs(value) {
  return `${value.toFixed(1)} ms`;
}

function collectNodeTypes(node, types = []) {
  if (!node || typeof node !== "object") return types;
  if (typeof node["Node Type"] === "string") {
    types.push({ type: node["Node Type"], relation: node["Relation Name"] ?? null, index: node["Index Name"] ?? null });
  }
  if (Array.isArray(node.Plans)) {
    for (const child of node.Plans) collectNodeTypes(child, types);
  }
  return types;
}

async function waitForRevisionEvent(response, timeoutMs) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let timerId;
  const timer = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error(`timed out waiting for SSE revision event after ${timeoutMs}ms`)), timeoutMs);
    timerId.unref?.();
  });
  const readLoop = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("SSE stream closed before revision event");
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        if (block.split("\n").some((line) => line.trim() === "event: revision")) {
          return block;
        }
      }
    }
  })();
  try {
    return await Promise.race([readLoop, timer]);
  } finally {
    clearTimeout(timerId);
    reader.cancel().catch(() => {});
  }
}

async function setup() {
  const suffix = randomBytes(4).toString("hex");
  const email = `scale-${suffix}@example.com`;
  const deviceID = `scale-device-${suffix}`;

  const codeRes = await requestJson(`${LB_URL}/v1/login/code`, { method: "POST", json: { email } });
  assert.equal(codeRes.status, 200, `login code failed: ${JSON.stringify(codeRes.body)}`);
  assert.ok(codeRes.body?.devCode, "expected devCode in login code response");

  const verifyRes = await requestJson(`${LB_URL}/v1/login/verify`, {
    method: "POST",
    json: { email, code: codeRes.body.devCode, deviceID },
  });
  assert.equal(verifyRes.status, 200, `login verify failed: ${JSON.stringify(verifyRes.body)}`);
  const sessionToken = verifyRes.body?.sessionToken;
  assert.ok(sessionToken, "expected sessionToken");

  const teamRes = await requestJson(`${LB_URL}/v1/teams`, {
    method: "POST",
    token: sessionToken,
    json: { name: `scale-team-${suffix}`, workspace: `scale-ws-${suffix}`, deviceID },
  });
  assert.equal(teamRes.status, 200, `create team failed: ${JSON.stringify(teamRes.body)}`);
  const teamID = teamRes.body.team.id;
  const workspaceID = teamRes.body.workspace.id;
  const token = teamRes.body.sessionToken ?? sessionToken;

  const drives = [];
  for (const name of ["scale-main", "scale-w1", "scale-w2", "scale-w3"]) {
    const driveRes = await requestJson(
      `${LB_URL}/v1/teams/${encodeURIComponent(teamID)}/workspaces/${encodeURIComponent(workspaceID)}/file-spaces`,
      { method: "POST", token, json: { name, deviceID, encryptionMode: "none" } },
    );
    assert.equal(driveRes.status, 200, `create drive ${name} failed: ${JSON.stringify(driveRes.body)}`);
    drives.push({ name, id: driveRes.body.fileSpace.id });
  }

  const mainDrive = drives[0];
  const driveKeyRes = await requestJson(
    `${LB_URL}/v1/teams/${encodeURIComponent(teamID)}/workspaces/${encodeURIComponent(workspaceID)}/file-spaces/${encodeURIComponent(mainDrive.id)}/keys`,
    { method: "POST", token, json: { name: "scale-main-write", access: "write" } },
  );
  assert.equal(driveKeyRes.status, 201, `create drive key failed: ${JSON.stringify(driveKeyRes.body)}`);

  const wsKeyRes = await requestJson(`${LB_URL}/v1/keys`, {
    method: "POST",
    token,
    json: { teamID, workspaceID, name: "scale-workspace-admin", access: "admin", ownerType: "workspace" },
  });
  assert.equal(wsKeyRes.status, 201, `create workspace key failed: ${JSON.stringify(wsKeyRes.body)}`);

  return {
    drives,
    mainDrive,
    mainKey: driveKeyRes.body.secret,
    workspaceKey: wsKeyRes.body.secret,
    suffix,
  };
}

async function verifyCrossInstanceSse(mainKey) {
  const abortController = new AbortController();
  try {
    const sseResponse = await fetch(`${API1_URL}/v1/files/events?after=0`, {
      headers: { Authorization: `Bearer ${mainKey}`, Accept: "text/event-stream" },
      signal: abortController.signal,
    });
    assert.equal(sseResponse.status, 200, `SSE open failed with status ${sseResponse.status}`);
    await new Promise((resolve) => setTimeout(resolve, 250));

    const eventPromise = waitForRevisionEvent(sseResponse, 3000);
    eventPromise.catch(() => {});
    const start = performance.now();
    const putResponse = await fetch(`${API2_URL}/v1/files/content?path=/sse-cross-node.txt`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${mainKey}`, "Content-Type": "text/plain" },
      body: "hello-from-api-2",
    });
    await putResponse.body?.cancel();
    assert.ok(putResponse.status === 200 || putResponse.status === 201, `PUT failed with status ${putResponse.status}`);
    await eventPromise;
    return performance.now() - start;
  } finally {
    abortController.abort();
  }
}

async function verifyCrossInstanceLocks(mainKey) {
  const path = "/sse-cross-node.txt";
  const lock = (base, action, body) => requestJson(`${base}/v1/files/locks/${action}`, { method: "POST", token: mainKey, json: { path, ...body } });

  const acquireA = await lock(API1_URL, "acquire", { lockType: "write", ownerID: "node-a" });
  assert.equal(acquireA.status, 200, `lock acquire node-a failed: ${JSON.stringify(acquireA.body)}`);

  const acquireBConflict = await lock(API2_URL, "acquire", { lockType: "write", ownerID: "node-b" });
  assert.equal(acquireBConflict.status, 409, `expected 409 conflict, got ${acquireBConflict.status}`);
  assert.equal(acquireBConflict.body?.code, "file_locked", `expected file_locked code, got ${JSON.stringify(acquireBConflict.body)}`);

  const releaseA = await lock(API1_URL, "release", { ownerID: "node-a" });
  assert.equal(releaseA.status, 200, `lock release node-a failed: ${JSON.stringify(releaseA.body)}`);

  const acquireBAfter = await lock(API2_URL, "acquire", { lockType: "write", ownerID: "node-b" });
  assert.equal(acquireBAfter.status, 200, `lock acquire node-b after release failed: ${JSON.stringify(acquireBAfter.body)}`);

  const releaseB = await lock(API2_URL, "release", { ownerID: "node-b" });
  assert.equal(releaseB.status, 200, `lock release node-b failed: ${JSON.stringify(releaseB.body)}`);
}

const INSERT_ITEMS_SQL =
  "INSERT INTO supadrive_file_space_items (id, file_space_id, branch_id, parent_item_id, kind, name, name_key, version, size_bytes, content_type, modified_at, object_key, encrypted) VALUES";

function seedLargeDrive(fileSpaceID, suffix) {
  const itemRow = (id, parentID, kind, name, sizeBytes = null, contentType = null, objectKey = null) =>
    `(${sqlLiteral(id)}, ${sqlLiteral(fileSpaceID)}, 'main', ${parentID ? sqlLiteral(parentID) : "NULL"}, ${sqlLiteral(kind)}, ${sqlLiteral(name)}, ${sqlLiteral(name.toLowerCase())}, 1, ${sizeBytes ?? "NULL"}, ${contentType ? sqlLiteral(contentType) : "NULL"}, NOW(), ${objectKey ? sqlLiteral(objectKey) : "NULL"}, false)`;

  const folderValues = [];
  const fileValues = [];
  const basePerFolder = Math.floor(FILE_COUNT / FOLDER_COUNT);
  const remainder = FILE_COUNT % FOLDER_COUNT;
  const folderFileCounts = [];

  for (let d = 0; d < FOLDER_COUNT; d += 1) {
    const dirName = `dir-${String(d).padStart(2, "0")}`;
    const dirID = `seed_${suffix}_dir_${String(d).padStart(2, "0")}`;
    folderValues.push(itemRow(dirID, null, "folder", dirName));
    const count = basePerFolder + (d < remainder ? 1 : 0);
    folderFileCounts.push(count);
    for (let f = 0; f < count; f += 1) {
      const fileName = `file-${String(f).padStart(2, "0")}.txt`;
      const fileID = `seed_${suffix}_d${String(d).padStart(2, "0")}_f${String(f).padStart(3, "0")}`;
      fileValues.push(itemRow(fileID, dirID, "file", fileName, 1024, "application/octet-stream", `bench/${fileSpaceID}/${dirName}/${fileName}`));
    }
  }

  const deepFolderValues = [];
  let prevParent = null;
  for (const [i, name] of ["deep", "l1", "l2", "l3", "l4", "l5"].entries()) {
    const id = `seed_${suffix}_deep_${i}`;
    deepFolderValues.push(itemRow(id, prevParent, "folder", name));
    prevParent = id;
  }
  const targetValue = itemRow(`seed_${suffix}_deep_target`, prevParent, "file", "target.txt", 1024, "text/plain", `bench/${fileSpaceID}${DEEP_TARGET_PATH}`);

  const targetRevision = Math.max(5060, FILE_COUNT + 60);
  const seededBytes = (FILE_COUNT + 1) * 1024;
  const seedSql = [
    "BEGIN;",
    INSERT_ITEMS_SQL,
    folderValues.join(",\n") + ";",
    INSERT_ITEMS_SQL,
    fileValues.join(",\n") + ";",
    INSERT_ITEMS_SQL,
    deepFolderValues.join(",\n") + ";",
    `${INSERT_ITEMS_SQL} ${targetValue};`,
    `INSERT INTO supadrive_file_space_revisions (file_space_id, revision, bootstrapped, published_revision) VALUES (${sqlLiteral(fileSpaceID)}, ${targetRevision}, true, ${targetRevision}) ON CONFLICT (file_space_id) DO UPDATE SET bootstrapped = true, revision = GREATEST(supadrive_file_space_revisions.revision, ${targetRevision}), published_revision = GREATEST(supadrive_file_space_revisions.published_revision, ${targetRevision});`,
    `UPDATE supadrive_file_spaces SET used_bytes = used_bytes + ${seededBytes} WHERE id = ${sqlLiteral(fileSpaceID)};`,
    `UPDATE supadrive_branches SET head_revision = GREATEST(head_revision, ${targetRevision}) WHERE file_space_id = ${sqlLiteral(fileSpaceID)} AND id = 'main';`,
    "COMMIT;",
    "ANALYZE supadrive_file_space_items;",
  ].join("\n");

  runPsql(seedSql);

  const probeDirID = `seed_${suffix}_dir_10`;
  const explainRaw = runPsql(
    `EXPLAIN (FORMAT JSON) SELECT id, name, kind FROM supadrive_file_space_items WHERE file_space_id = ${sqlLiteral(fileSpaceID)} AND branch_id = 'main' AND coalesce(parent_item_id, '') = ${sqlLiteral(probeDirID)} AND name_key = 'file-42.txt' AND deleted_at IS NULL;`,
  );
  const parsed = JSON.parse(explainRaw);
  const nodes = collectNodeTypes(parsed[0]?.Plan);
  const usesIndexScan = nodes.some((node) => node.type.includes("Index Scan"));
  const hasSeqScan = nodes.some((node) => node.type === "Seq Scan" && node.relation === "supadrive_file_space_items");
  assert.ok(usesIndexScan, `expected Index Scan in plan, got ${JSON.stringify(nodes)}`);
  assert.equal(hasSeqScan, false, `unexpected Seq Scan in plan, got ${JSON.stringify(nodes)}`);

  return {
    folderFileCounts,
    indexSummary: nodes.map((node) => (node.index ? `${node.type}(${node.index})` : node.type)).join(" -> "),
  };
}

function randomSeededPath(folderFileCounts) {
  const dirIndex = Math.floor(Math.random() * FOLDER_COUNT);
  const fileIndex = Math.floor(Math.random() * folderFileCounts[dirIndex]);
  return `/dir-${String(dirIndex).padStart(2, "0")}/file-${String(fileIndex).padStart(2, "0")}.txt`;
}

async function runBenchmarks(mainKey, folderFileCounts) {
  for (let i = 0; i < 5; i += 1) {
    const res = await requestJson(`${LB_URL}/v1/files/stat?path=${encodeURIComponent(DEEP_TARGET_PATH)}`, { token: mainKey });
    assert.equal(res.status, 200, `warmup stat failed: ${res.status}`);
  }

  const statLatencies = [];
  for (let i = 0; i < 100; i += 1) {
    const targetPath = i % 2 === 0 ? DEEP_TARGET_PATH : randomSeededPath(folderFileCounts);
    const start = performance.now();
    const res = await requestJson(`${LB_URL}/v1/files/stat?path=${encodeURIComponent(targetPath)}`, { token: mainKey });
    statLatencies.push(performance.now() - start);
    assert.equal(res.status, 200, `stat ${targetPath} failed: ${res.status}`);
  }

  const statsLatencies = [];
  for (let i = 0; i < 30; i += 1) {
    const paths = [DEEP_TARGET_PATH];
    while (paths.length < 50) {
      paths.push(randomSeededPath(folderFileCounts));
    }
    const start = performance.now();
    const res = await requestJson(`${LB_URL}/v1/files/stats`, { method: "POST", token: mainKey, json: { paths } });
    statsLatencies.push(performance.now() - start);
    assert.equal(res.status, 200, `stats failed: ${res.status}`);
    const results = res.body?.results ?? [];
    assert.equal(results.length, 50, `expected 50 stats results, got ${results.length}`);
    assert.ok(results.every((entry) => entry.status === 200), "expected all 50 stats entries to return 200");
  }

  const treeLatencies = [];
  const expectedTreeCount = Math.min(50, folderFileCounts[10]);
  for (let i = 0; i < 30; i += 1) {
    const start = performance.now();
    const res = await requestJson(`${LB_URL}/v1/files/tree?path=/dir-10&limit=50`, { token: mainKey });
    treeLatencies.push(performance.now() - start);
    assert.equal(res.status, 200, `tree failed: ${res.status}`);
    assert.equal(res.body?.items?.length, expectedTreeCount, `expected ${expectedTreeCount} tree items, got ${res.body?.items?.length}`);
    if (folderFileCounts[10] > 50) {
      assert.ok(res.body?.nextCursor !== null && res.body?.nextCursor !== undefined, "expected non-null nextCursor");
    }
  }

  const writeLatencies = [];
  for (let i = 0; i < 30; i += 1) {
    const start = performance.now();
    const res = await fetch(`${LB_URL}/v1/files/content?path=${encodeURIComponent(`/bench-writes/w-${i}.txt`)}&mkdirs=true`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${mainKey}`, "Content-Type": "text/plain" },
      body: `bench-payload-${i}`,
    });
    await res.body?.cancel();
    writeLatencies.push(performance.now() - start);
    assert.ok(res.status === 200 || res.status === 201, `write failed with status ${res.status}`);
  }

  return {
    stat: summarize(statLatencies),
    stats: summarize(statsLatencies),
    tree: summarize(treeLatencies),
    write: summarize(writeLatencies),
  };
}

async function runConcurrentBurst(drives, mainKey, workspaceKey) {
  const writerCount = Math.floor(CONCURRENCY / 2);
  const readerCount = CONCURRENCY - writerCount;
  const writeLatencies = [];
  const readLatencies = [];
  const errors = [];
  const connQuery = "SELECT count(*)::int FROM pg_stat_activity WHERE datname = 'supadrive';";
  let maxPgConnections = Number(runPsql(connQuery));
  let burstActive = true;

  const sampler = (async () => {
    while (burstActive) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (!burstActive) break;
      try {
        const { stdout } = await execFileAsync("docker", [...psqlArgs, "-c", connQuery], { encoding: "utf8" });
        const count = Number(stdout.trim());
        if (count > maxPgConnections) maxPgConnections = count;
      } catch {
      }
    }
  })();

  const burstStart = performance.now();
  const tasks = [];

  for (let w = 0; w < writerCount; w += 1) {
    const drive = drives[w % drives.length];
    tasks.push((async () => {
      for (let op = 0; op < OPS_PER_WORKER; op += 1) {
        const targetPath = `/burst/w-${w}-o-${op}.txt`;
        const start = performance.now();
        try {
          const res = await fetch(`${LB_URL}/v1/files/content?path=${encodeURIComponent(targetPath)}&mkdirs=true`, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${workspaceKey}`,
              "X-Supadrive-File-Space-Id": drive.id,
              "Content-Type": "text/plain",
            },
            body: `burst-${drive.name}-${w}-${op}`,
          });
          await res.body?.cancel();
          const elapsed = performance.now() - start;
          if (res.status === 200 || res.status === 201) {
            writeLatencies.push(elapsed);
          } else {
            errors.push(`write ${drive.name} ${targetPath}: HTTP ${res.status}`);
          }
        } catch (error) {
          errors.push(`write ${drive.name} ${targetPath}: ${error.message}`);
        }
      }
    })());
  }

  for (let r = 0; r < readerCount; r += 1) {
    tasks.push((async () => {
      for (let op = 0; op < OPS_PER_WORKER; op += 1) {
        const url = op % 2 === 0
          ? `${LB_URL}/v1/files/stat?path=${encodeURIComponent(DEEP_TARGET_PATH)}`
          : `${LB_URL}/v1/files/tree?path=/dir-10&limit=50`;
        const start = performance.now();
        try {
          const res = await requestJson(url, { token: mainKey });
          const elapsed = performance.now() - start;
          if (res.status === 200) {
            readLatencies.push(elapsed);
          } else {
            errors.push(`read ${url}: HTTP ${res.status}`);
          }
        } catch (error) {
          errors.push(`read ${url}: ${error.message}`);
        }
      }
    })());
  }

  await Promise.all(tasks);
  const totalMs = performance.now() - burstStart;
  burstActive = false;
  await sampler;

  const totalRequests = CONCURRENCY * OPS_PER_WORKER;
  assert.equal(errors.length, 0, `burst had ${errors.length} errors:\n${errors.slice(0, 10).join("\n")}`);

  return {
    totalRequests,
    totalMs,
    reqPerSec: (totalRequests / totalMs) * 1000,
    writes: summarize(writeLatencies),
    reads: summarize(readLatencies),
    maxPgConnections,
  };
}

function printSummary(sseMs, indexSummary, bench, burst) {
  const rows = [
    ["Cross-node SSE delivery", "1", fmtMs(sseMs), "-", "-"],
    ["GET /v1/files/stat (5k drive)", String(bench.stat.count), fmtMs(bench.stat.p50), fmtMs(bench.stat.p95), fmtMs(bench.stat.p99)],
    ["POST /v1/files/stats (50 paths)", String(bench.stats.count), fmtMs(bench.stats.p50), fmtMs(bench.stats.p95), fmtMs(bench.stats.p99)],
    ["GET /v1/files/tree (limit=50)", String(bench.tree.count), fmtMs(bench.tree.p50), fmtMs(bench.tree.p95), fmtMs(bench.tree.p99)],
    ["PUT /v1/files/content (mkdirs)", String(bench.write.count), fmtMs(bench.write.p50), fmtMs(bench.write.p95), fmtMs(bench.write.p99)],
    ["Burst writes (4 drives)", String(burst.writes.count), fmtMs(burst.writes.p50), fmtMs(burst.writes.p95), fmtMs(burst.writes.p99)],
    ["Burst reads (scale-main)", String(burst.reads.count), fmtMs(burst.reads.p50), fmtMs(burst.reads.p95), fmtMs(burst.reads.p99)],
  ];
  const header = ["Metric", "Count", "p50", "p95", "p99"];
  const widths = header.map((col, idx) => Math.max(col.length, ...rows.map((row) => row[idx].length)));
  const formatRow = (row) => row.map((cell, idx) => cell.padEnd(widths[idx])).join("  ");

  console.log("");
  console.log(formatRow(header));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const row of rows) {
    console.log(formatRow(row));
  }
  console.log("");
  console.log(`Index plan: ${indexSummary}`);
  console.log(`Burst total: ${burst.totalRequests} reqs in ${burst.totalMs.toFixed(0)} ms (${burst.reqPerSec.toFixed(1)} req/s)`);
  console.log(`Max Postgres backend connections (datname=supadrive): ${burst.maxPgConnections}`);
}

const { drives, mainDrive, mainKey, workspaceKey, suffix } = await setup();
console.log(`Setup complete: team workspace with ${drives.length} drives (main=${mainDrive.id})`);

const sseMs = await verifyCrossInstanceSse(mainKey);
console.log(`Cross-instance SSE verified in ${sseMs.toFixed(1)} ms`);

await verifyCrossInstanceLocks(mainKey);
console.log("Cross-instance advisory locks verified");

const { folderFileCounts, indexSummary } = seedLargeDrive(mainDrive.id, suffix);
console.log(`Seeded ${FILE_COUNT + 1} files and ${FOLDER_COUNT + 6} folders; plan=${indexSummary}`);

const bench = await runBenchmarks(mainKey, folderFileCounts);
const burst = await runConcurrentBurst(drives, mainKey, workspaceKey);
printSummary(sseMs, indexSummary, bench, burst);

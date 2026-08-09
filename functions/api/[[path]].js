/**
 * Entrance-exam API — Cloudflare Pages Functions + D1.
 *
 * Serves the same contract the legacy Express/Mongo backend exposed, so the
 * Vue 2 frontend works unchanged: responses are wrapped as { data: ... },
 * documents carry Mongo-style `_id` fields, login failures are 403, duplicate
 * registrations are 409, and the code runner returns { status, data } with
 * "output,yes|no," pairs. Code execution is delegated to the public Wandbox API
 * (keyless; the public Piston API went whitelist-only in Feb 2026).
 */

const WANDBOX_URL = "https://wandbox.org/api/compile.json";
const PBKDF2_ITERATIONS = 100000;
const TOKEN_TTL_SECONDS = 24 * 60 * 60;

/* ---------- small utils ---------- */

const enc = new TextEncoder();

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newId() {
  return crypto.randomUUID().replace(/-/g, "");
}

function b64url(bytes) {
  const bin = String.fromCharCode(...new Uint8Array(bytes));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlToStr(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return atob(s);
}

function corsHeaders(request) {
  return {
    "Access-Control-Allow-Origin": request.headers.get("Origin") || "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function json(request, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(request) },
  });
}

/* ---------- crypto: passwords + JWT ---------- */

async function hashPassword(password, saltHex) {
  const salt = new Uint8Array(saltHex.match(/.{2}/g).map((b) => parseInt(b, 16)));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    key,
    256
  );
  return hex(bits);
}

async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

async function signToken(payload, secret) {
  const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(sig)}`;
}

async function verifyToken(token, secret) {
  try {
    const [header, body, sig] = token.split(".");
    if (!header || !body || !sig) return null;
    const sigBytes = Uint8Array.from(b64urlToStr(sig), (c) => c.charCodeAt(0));
    const ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      sigBytes,
      enc.encode(`${header}.${body}`)
    );
    if (!ok) return null;
    const payload = JSON.parse(b64urlToStr(body));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function authenticate(request, env) {
  const token = request.headers.get("Authorization");
  if (!token) return null;
  return verifyToken(token.replace(/^Bearer\s+/i, ""), env.JWT_SECRET);
}

/* ---------- serialization ---------- */

function serializeExam(row) {
  const [year, month, date] = row.exam_date.split("-").map(Number);
  return {
    _id: row.id,
    name: row.name,
    date: { date, month, year },
    startTime: { hours: row.start_hours, minutes: row.start_minutes },
    endTime: { hours: row.end_hours, minutes: row.end_minutes },
  };
}

function serializeQuestion(row) {
  return { ...JSON.parse(row.doc), _id: row.id, name: row.name, difficulty: row.difficulty };
}

async function examWithQuestions(env, row) {
  const exam = serializeExam(row);
  const qs = await env.DB.prepare(
    `SELECT q.* FROM questions q
     JOIN exam_questions eq ON eq.question_id = q.id
     WHERE eq.exam_id = ? ORDER BY eq.ord`
  )
    .bind(row.id)
    .all();
  exam.questions = qs.results.map(serializeQuestion);
  return exam;
}

/* ---------- code runner (Wandbox) ---------- */

const WANDBOX_COMPILERS = { java: "openjdk-jdk-22+36", python: "cpython-3.14.0", c_cpp: "gcc-13.2.0" };

function splitArgsList(s) {
  const inner = String(s ?? "").trim().replace(/^\{/, "").replace(/\}$/, "");
  if (inner.trim() === "") return [];
  return inner.split(",").map((t) => t.trim());
}

// "5" -> numeric literal, anything else -> quoted string literal
function literalFor(token) {
  if (/^-?\d+$/.test(token) || /^-?\d*\.\d+$/.test(token)) return token;
  return JSON.stringify(token);
}

function buildHarness(language, code, cases) {
  if (language === "java") {
    // Client wraps user code as `public class codeRunner { ... }`; Wandbox
    // compiles it as prog.java, so the public modifier must go or javac
    // rejects the file/class name mismatch. Wandbox runs the class with main.
    code = code.replace(/public\s+class\s+codeRunner/, "class codeRunner");
    const calls = cases
      .map(({ args, expected }) => {
        const call = `cr.solution(${args.map((a) => literalFor(a)).join(", ")})`;
        return `      { String s = "" + ${call}; sb.append(s).append(",").append(s.equals(${JSON.stringify(
          expected
        )}) ? "yes" : "no").append(","); }`;
      })
      .join("\n");
    return `class Main {
  public static void main(String[] args) {
    StringBuilder sb = new StringBuilder();
    codeRunner cr = new codeRunner();
${calls}
    System.out.print(sb);
  }
}
${code}
`;
  }

  if (language === "python") {
    const tuples = cases
      .map(({ args, expected }) => {
        const argList = args.map((a) => literalFor(a)).join(", ") + (args.length === 1 ? "," : "");
        return `((${argList}), ${JSON.stringify(expected)})`;
      })
      .join(", ");
    return `${code}

import sys as _sys
_out = []
for _args, _exp in [${tuples}]:
    _s = str(solution(*_args))
    _out.append(_s + "," + ("yes" if _s == _exp else "no"))
_sys.stdout.write(",".join(_out) + ",")
`;
  }

  // c_cpp
  const blocks = cases
    .map(({ args, expected }) => {
      const call = `solution(${args.map((a) => literalFor(a)).join(", ")})`;
      return `  { std::ostringstream t; t << ${call}; std::string s = t.str(); sb << s << "," << ((s == std::string(${JSON.stringify(
        expected
      )})) ? "yes" : "no") << ","; }`;
    })
    .join("\n");
  return `#include <iostream>
#include <sstream>
#include <string>
#include <vector>
#include <algorithm>
#include <cmath>
using namespace std;
${code}
int main() {
  std::ostringstream sb;
${blocks}
  std::cout << sb.str();
  return 0;
}
`;
}

async function runCode(request, body) {
  const { code, testCases, language } = body?.data || {};
  const compiler = WANDBOX_COMPILERS[language];
  if (!code || !testCases || !compiler) {
    return json(request, { status: "Runtime Error", data: "invalid run request" }, 400);
  }

  const inputs = (testCases.input || []).map(splitArgsList);
  const expected = splitArgsList(testCases.expectedOutput);
  const cases = inputs.map((args, i) => ({ args, expected: expected[i] ?? "" }));

  let result;
  try {
    const res = await fetch(WANDBOX_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ compiler, code: buildHarness(language, code, cases) }),
    });
    if (!res.ok) throw new Error(`wandbox ${res.status}`);
    result = await res.json();
  } catch (e) {
    return json(request, { status: "Runtime Error", data: `code execution service unavailable (${e.message})` }, 502);
  }

  if (result.compiler_error) {
    return json(request, { status: "Compilation Error", data: result.compiler_error });
  }
  if (result.status !== "0" || result.signal) {
    return json(request, { status: "Runtime Error", data: result.program_error || "runtime error" });
  }
  return json(request, { status: "success", data: result.program_output });
}

/* ---------- route handlers ---------- */

async function register(request, env, body) {
  const { name, email, password } = body || {};
  if (!name || !email || !password) return json(request, { message: "missing fields" }, 400);
  const normEmail = String(email).trim().toLowerCase();
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(normEmail).first();
  if (existing) return json(request, { message: "User Already Registered" }, 409);

  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const passwordHash = await hashPassword(password, salt);
  const id = newId();
  await env.DB.prepare(
    "INSERT INTO users (id, name, email, password_hash, salt, role) VALUES (?, ?, ?, ?, ?, 'examinee')"
  )
    .bind(id, name, normEmail, passwordHash, salt)
    .run();
  return json(request, { data: { _id: id, name, email: normEmail, role: "examinee" } });
}

async function login(request, env, body) {
  const { email, password } = body || {};
  const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?")
    .bind(String(email || "").trim().toLowerCase())
    .first();
  if (!user) return json(request, { message: "Invalid Username Or Password" }, 403);
  const hash = await hashPassword(String(password || ""), user.salt);
  if (hash !== user.password_hash) return json(request, { message: "Invalid Username Or Password" }, 403);

  const token = await signToken(
    {
      sub: user.id,
      name: user.name,
      role: user.role,
      exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    },
    env.JWT_SECRET
  );
  return json(request, { data: { token, name: user.name, role: user.role, _id: user.id } });
}

async function listExaminees(request, env) {
  const rows = await env.DB.prepare(
    "SELECT id, name, email FROM users WHERE role = 'examinee' ORDER BY name"
  ).all();
  return json(request, {
    data: rows.results.map((u) => ({ _id: u.id, name: u.name, email: u.email })),
  });
}

async function listAssesmentsForUser(request, env, userId) {
  const rows = await env.DB.prepare(
    `SELECT e.* FROM exams e
     JOIN exam_examinees ee ON ee.exam_id = e.id
     WHERE ee.user_id = ?
     ORDER BY e.exam_date`
  )
    .bind(userId)
    .all();
  return json(request, { data: rows.results.map(serializeExam) });
}

async function listAllAssesments(request, env) {
  const rows = await env.DB.prepare("SELECT * FROM exams ORDER BY exam_date DESC").all();
  const data = [];
  for (const row of rows.results) {
    const exam = serializeExam(row);
    const examinees = await env.DB.prepare(
      `SELECT u.id, u.name FROM users u JOIN exam_examinees ee ON ee.user_id = u.id WHERE ee.exam_id = ?`
    )
      .bind(row.id)
      .all();
    const questions = await env.DB.prepare(
      `SELECT q.id, q.name FROM questions q JOIN exam_questions eq ON eq.question_id = q.id WHERE eq.exam_id = ? ORDER BY eq.ord`
    )
      .bind(row.id)
      .all();
    exam.examinees = examinees.results.map((u) => ({ _id: u.id, name: u.name }));
    exam.questions = questions.results.map((q) => ({ _id: q.id, name: q.name }));
    data.push(exam);
  }
  return json(request, { data });
}

async function getSampleAssesment(request, env) {
  const row = await env.DB.prepare("SELECT * FROM exams WHERE name = 'Sample Exam'").first();
  if (!row) return json(request, { message: "not found" }, 404);
  return json(request, { data: await examWithQuestions(env, row) });
}

async function getAssesment(request, env, id) {
  const row = await env.DB.prepare("SELECT * FROM exams WHERE id = ?").bind(id).first();
  if (!row) return json(request, { message: "not found" }, 404);
  return json(request, { data: await examWithQuestions(env, row) });
}

async function addExam(request, env, body) {
  const { name, date, startTime, endTime, examinees = [], questions = [] } = body || {};
  if (!name || !date || !startTime || !endTime) return json(request, { message: "missing fields" }, 400);
  const id = newId();
  const examDate = `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.date).padStart(2, "0")}`;
  const stmts = [
    env.DB.prepare(
      "INSERT INTO exams (id, name, exam_date, start_hours, start_minutes, end_hours, end_minutes) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, name, examDate, startTime.hours, startTime.minutes, endTime.hours, endTime.minutes),
  ];
  for (const userId of examinees.filter(Boolean)) {
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO exam_examinees (exam_id, user_id) VALUES (?, ?)").bind(id, userId)
    );
  }
  questions.filter(Boolean).forEach((qid, i) => {
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO exam_questions (exam_id, question_id, ord) VALUES (?, ?, ?)").bind(
        id,
        qid,
        i
      )
    );
  });
  await env.DB.batch(stmts);
  return json(request, { data: { _id: id, name } });
}

async function deleteExam(request, env, id) {
  const row = await env.DB.prepare("SELECT name FROM exams WHERE id = ?").bind(id).first();
  if (!row) return json(request, { message: "not found" }, 404);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM exam_examinees WHERE exam_id = ?").bind(id),
    env.DB.prepare("DELETE FROM exam_questions WHERE exam_id = ?").bind(id),
    env.DB.prepare("DELETE FROM answers WHERE exam_id = ?").bind(id),
    env.DB.prepare("DELETE FROM exams WHERE id = ?").bind(id),
  ]);
  return json(request, { data: { _id: id, name: row.name } });
}

async function listQuestions(request, env) {
  const rows = await env.DB.prepare("SELECT * FROM questions ORDER BY created_at DESC").all();
  return json(request, { data: rows.results.map(serializeQuestion) });
}

async function getQuestion(request, env, id) {
  const row = await env.DB.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first();
  if (!row) return json(request, { message: "not found" }, 404);
  return json(request, { data: serializeQuestion(row) });
}

async function addQuestion(request, env, body) {
  const { name, difficulty } = body || {};
  if (!name || !difficulty) return json(request, { message: "missing fields" }, 400);
  const id = newId();
  await env.DB.prepare("INSERT INTO questions (id, name, difficulty, doc) VALUES (?, ?, ?, ?)")
    .bind(id, name, difficulty, JSON.stringify(body))
    .run();
  return json(request, { data: { _id: id, name } });
}

async function deleteQuestion(request, env, id) {
  const row = await env.DB.prepare("SELECT name FROM questions WHERE id = ?").bind(id).first();
  if (!row) return json(request, { message: "not found" }, 404);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM exam_questions WHERE question_id = ?").bind(id),
    env.DB.prepare("DELETE FROM questions WHERE id = ?").bind(id),
  ]);
  return json(request, { data: { _id: id, name: row.name } });
}

async function submitAnswer(request, env, body, auth) {
  const { exam, question, answer, testCasesPassed } = body || {};
  if (!exam || !question || answer == null) return json(request, { message: "missing fields" }, 400);
  const id = newId();
  await env.DB.prepare(
    `INSERT INTO answers (id, exam_id, question_id, user_id, answer, test_cases_passed)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (exam_id, question_id, user_id)
     DO UPDATE SET answer = excluded.answer, test_cases_passed = excluded.test_cases_passed,
                   submitted_at = datetime('now')`
  )
    .bind(id, exam, question, auth.sub, String(answer), Number(testCasesPassed) || 0)
    .run();
  return json(request, { data: { _id: id } });
}

async function listSubmissionUsers(request, env, examId) {
  const rows = await env.DB.prepare(
    `SELECT a.id, u.id AS uid, u.name AS uname, a.test_cases_passed
     FROM answers a JOIN users u ON u.id = a.user_id
     WHERE a.exam_id = ?`
  )
    .bind(examId)
    .all();
  return json(request, {
    data: rows.results.map((r) => ({
      _id: r.id,
      userId: { _id: r.uid, name: r.uname },
      testCasesPassed: r.test_cases_passed,
    })),
  });
}

async function answersByUser(request, env, examId, userId) {
  const rows = await env.DB.prepare(
    `SELECT a.*, q.id AS qid, q.name AS qname, q.difficulty AS qdifficulty, q.doc AS qdoc
     FROM answers a JOIN questions q ON q.id = a.question_id
     WHERE a.exam_id = ? AND a.user_id = ?`
  )
    .bind(examId, userId)
    .all();
  return json(request, {
    data: rows.results.map((r) => ({
      _id: r.id,
      answer: r.answer,
      testCasesPassed: r.test_cases_passed,
      question: serializeQuestion({ id: r.qid, name: r.qname, difficulty: r.qdifficulty, doc: r.qdoc }),
    })),
  });
}

/* ---------- router ---------- */

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  const url = new URL(request.url);
  // "/api/auth/login" -> ["auth", "login"]
  const parts = url.pathname.replace(/^\/api\/?/, "").replace(/\/+$/, "").split("/").filter(Boolean);
  const method = request.method;
  let body = null;
  if (method === "POST") {
    try {
      body = await request.json();
    } catch {
      body = null;
    }
  }

  try {
    /* public */
    if (method === "POST" && parts[0] === "auth" && parts[1] === "register") return register(request, env, body);
    if (method === "POST" && parts[0] === "auth" && parts[1] === "login") return login(request, env, body);

    /* everything else needs a valid token */
    const auth = await authenticate(request, env);
    if (!auth) return json(request, { message: "unauthorized" }, 401);
    const isExaminer = auth.role === "examiner";

    if (parts[0] === "auth" && parts[1] === "examinees" && method === "GET") {
      if (!isExaminer) return json(request, { message: "forbidden" }, 403);
      return listExaminees(request, env);
    }

    if (parts[0] === "assesments") {
      if (method === "POST" && parts[1] === "answer") return runCode(request, body);
      if (method === "GET" && parts.length === 1) {
        const userId = url.searchParams.get("userId") || auth.sub;
        return listAssesmentsForUser(request, env, userId);
      }
      if (method === "GET" && parts[1] === "allassesments") {
        if (!isExaminer) return json(request, { message: "forbidden" }, 403);
        return listAllAssesments(request, env);
      }
      if (method === "GET" && parts[1] === "sample") return getSampleAssesment(request, env);
      if (method === "GET" && parts.length === 2) return getAssesment(request, env, parts[1]);
      if (method === "POST" && parts.length === 1) {
        if (!isExaminer) return json(request, { message: "forbidden" }, 403);
        return addExam(request, env, body);
      }
      if (method === "DELETE" && parts.length === 2) {
        if (!isExaminer) return json(request, { message: "forbidden" }, 403);
        return deleteExam(request, env, parts[1]);
      }
    }

    if (parts[0] === "questions") {
      if (method === "GET" && parts.length === 1) return listQuestions(request, env);
      if (method === "GET" && parts.length === 2) return getQuestion(request, env, parts[1]);
      if (method === "POST" && parts.length === 1) {
        if (!isExaminer) return json(request, { message: "forbidden" }, 403);
        return addQuestion(request, env, body);
      }
      if (method === "DELETE" && parts.length === 2) {
        if (!isExaminer) return json(request, { message: "forbidden" }, 403);
        return deleteQuestion(request, env, parts[1]);
      }
    }

    if (parts[0] === "answers") {
      if (method === "POST" && parts.length === 1) return submitAnswer(request, env, body, auth);
      if (method === "GET" && parts[1] === "users" && parts.length === 3) {
        if (!isExaminer) return json(request, { message: "forbidden" }, 403);
        return listSubmissionUsers(request, env, parts[2]);
      }
      if (method === "GET" && parts[1] === "answerbyuser" && parts.length === 3) {
        if (!isExaminer) return json(request, { message: "forbidden" }, 403);
        return answersByUser(request, env, parts[2], url.searchParams.get("userId"));
      }
    }

    return json(request, { message: "not found" }, 404);
  } catch (e) {
    return json(request, { message: e.message || "internal error" }, 500);
  }
}

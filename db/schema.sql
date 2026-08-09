DROP TABLE IF EXISTS answers;
DROP TABLE IF EXISTS exam_examinees;
DROP TABLE IF EXISTS exam_questions;
DROP TABLE IF EXISTS exams;
DROP TABLE IF EXISTS questions;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  salt          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'examinee' CHECK (role IN ('examinee', 'examiner')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Full question document (inputFormat, outputFormat, sampleTestCases, testCases, ...)
-- is stored as JSON: the frontend round-trips it whole; only name/difficulty are listed.
CREATE TABLE questions (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  doc        TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE exams (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  exam_date     TEXT NOT NULL, -- YYYY-MM-DD
  start_hours   INTEGER NOT NULL,
  start_minutes INTEGER NOT NULL,
  end_hours     INTEGER NOT NULL,
  end_minutes   INTEGER NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE exam_examinees (
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (exam_id, user_id)
);

CREATE TABLE exam_questions (
  exam_id     TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  ord         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (exam_id, question_id)
);

-- One row per (exam, question, user): resubmitting overwrites the previous answer.
CREATE TABLE answers (
  id                TEXT PRIMARY KEY,
  exam_id           TEXT NOT NULL,
  question_id       TEXT NOT NULL,
  user_id           TEXT NOT NULL,
  answer            TEXT NOT NULL,
  test_cases_passed INTEGER NOT NULL DEFAULT 0,
  submitted_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (exam_id, question_id, user_id)
);

CREATE INDEX idx_answers_exam ON answers(exam_id);
CREATE INDEX idx_exam_examinees_user ON exam_examinees(user_id);

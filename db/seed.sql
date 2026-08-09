-- Demo data. Passwords: examiner@demo.com / Examiner@123, examinee@demo.com / Examinee@123

INSERT INTO users (id, name, email, password_hash, salt, role) VALUES
  ('a1b2c3d4e5f60718293a4b5c6d7e8f01', 'Demo Examiner', 'examiner@demo.com',
   '2b000db2130aee4493187f0345769d123ba9c42ddfd97d4c92beb1545bd19046', '940c34fcccfb25defd7636de6734b165', 'examiner'),
  ('b2c3d4e5f60718293a4b5c6d7e8f0102', 'Demo Examinee', 'examinee@demo.com',
   '71958cec425259bf65d64dd57e75e882fa634fe0c5d6e7155cf193841c867ed5', 'dc5b458166608f63285b719db8560a40', 'examinee');

INSERT INTO questions (id, name, difficulty, doc) VALUES
  ('c1000000000000000000000000000001', 'Sum of Two Numbers', 'easy', json('{
    "name": "Sum of Two Numbers",
    "statement": "Given two integers a and b, return their sum.",
    "difficulty": "easy",
    "inputFormat": { "type": ["int", "int"], "description": ["First integer a", "Second integer b"] },
    "outputFormat": { "type": "int", "description": "A single integer: the sum of a and b" },
    "constraints": ["-10^9 <= a, b <= 10^9"],
    "sampleTestCases": { "count": 1, "input": ["a = 2, b = 3"], "output": ["5"], "explanation": ["2 + 3 = 5"] },
    "testCases": { "input": ["{2,3}", "{10,20}", "{-5,5}"], "expectedOutput": "{5,30,0}" }
  }')),
  ('c1000000000000000000000000000002', 'Square of a Number', 'easy', json('{
    "name": "Square of a Number",
    "statement": "Given an integer n, return n multiplied by itself.",
    "difficulty": "easy",
    "inputFormat": { "type": ["int"], "description": ["An integer n"] },
    "outputFormat": { "type": "int", "description": "A single integer: n squared" },
    "constraints": ["-10^4 <= n <= 10^4"],
    "sampleTestCases": { "count": 1, "input": ["n = 4"], "output": ["16"], "explanation": ["4 * 4 = 16"] },
    "testCases": { "input": ["{2}", "{9}", "{-4}"], "expectedOutput": "{4,81,16}" }
  }')),
  ('c1000000000000000000000000000003', 'Maximum of Two Numbers', 'medium', json('{
    "name": "Maximum of Two Numbers",
    "statement": "Given two integers a and b, return the larger of the two.",
    "difficulty": "medium",
    "inputFormat": { "type": ["int", "int"], "description": ["First integer a", "Second integer b"] },
    "outputFormat": { "type": "int", "description": "A single integer: the maximum of a and b" },
    "constraints": ["-10^9 <= a, b <= 10^9"],
    "sampleTestCases": { "count": 1, "input": ["a = 3, b = 7"], "output": ["7"], "explanation": ["7 is greater than 3"] },
    "testCases": { "input": ["{3,7}", "{15,2}", "{-3,-8}"], "expectedOutput": "{7,15,-3}" }
  }'));

-- The Sample Exam is what visitors reach from "Give a Sample Exam"; its date is
-- irrelevant because the frontend skips timers for the exam named 'Sample Exam'.
INSERT INTO exams (id, name, exam_date, start_hours, start_minutes, end_hours, end_minutes) VALUES
  ('d1000000000000000000000000000001', 'Sample Exam', '2026-01-01', 0, 0, 23, 59),
  ('d1000000000000000000000000000002', 'DevOps Hiring Challenge', '2026-12-31', 10, 0, 18, 0);

INSERT INTO exam_questions (exam_id, question_id, ord) VALUES
  ('d1000000000000000000000000000001', 'c1000000000000000000000000000001', 0),
  ('d1000000000000000000000000000001', 'c1000000000000000000000000000002', 1),
  ('d1000000000000000000000000000001', 'c1000000000000000000000000000003', 2),
  ('d1000000000000000000000000000002', 'c1000000000000000000000000000001', 0),
  ('d1000000000000000000000000000002', 'c1000000000000000000000000000003', 1);

INSERT INTO exam_examinees (exam_id, user_id) VALUES
  ('d1000000000000000000000000000001', 'b2c3d4e5f60718293a4b5c6d7e8f0102'),
  ('d1000000000000000000000000000002', 'b2c3d4e5f60718293a4b5c6d7e8f0102');

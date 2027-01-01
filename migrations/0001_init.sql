-- 足球課管理：資料表
-- 每張業務資料表的主鍵都包含 team_id，外鍵也一起帶 team_id，
-- 所以一隊的紀錄在資料庫層就不可能指到另一隊的學員或課程。

CREATE TABLE teams (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  low        INTEGER NOT NULL DEFAULT 1 CHECK (low BETWEEN 1 AND 99), -- 剩幾堂時提醒
  message    TEXT,                                                    -- 通知訊息範本，空白就用預設
  created_at INTEGER NOT NULL
);

-- 帳號 ------------------------------------------------------------
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  team_id       TEXT NOT NULL REFERENCES teams(id),
  account       TEXT NOT NULL UNIQUE,          -- 一律小寫
  name          TEXT NOT NULL,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  salt          TEXT,
  password_hash TEXT,                          -- 還沒設定密碼時是 NULL
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE INDEX users_team ON users(team_id);

-- 設定密碼用的一次性連結，只存雜湊
CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- 登入狀態，只存雜湊
CREATE TABLE logins (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX logins_user ON logins(user_id);

CREATE TABLE login_failures (
  account TEXT NOT NULL,
  ip      TEXT NOT NULL,
  at      INTEGER NOT NULL
);
CREATE INDEX failures_account ON login_failures(account, at);
CREATE INDEX failures_ip ON login_failures(ip, at);

-- 課務 ------------------------------------------------------------
CREATE TABLE courses (
  team_id    TEXT NOT NULL REFERENCES teams(id),
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  weekday    INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),        -- 0 是週日
  start_time TEXT NOT NULL DEFAULT '',
  end_time   TEXT NOT NULL DEFAULT '',
  place      TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  active     INTEGER NOT NULL DEFAULT 1,
  is_test    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, id)
);

CREATE TABLE plans (
  team_id TEXT NOT NULL REFERENCES teams(id),
  id      TEXT NOT NULL,
  name    TEXT NOT NULL,
  lessons INTEGER NOT NULL CHECK (lessons > 0),
  price   INTEGER NOT NULL CHECK (price >= 0),
  is_test INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, id)
);

CREATE TABLE parents (
  team_id TEXT NOT NULL REFERENCES teams(id),
  id      TEXT NOT NULL,
  name    TEXT NOT NULL DEFAULT '',
  phone   TEXT NOT NULL DEFAULT '',
  line    TEXT NOT NULL DEFAULT '',
  email   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (team_id, id)
);

CREATE TABLE students (
  team_id    TEXT NOT NULL REFERENCES teams(id),
  id         TEXT NOT NULL,
  name       TEXT NOT NULL,
  birth      TEXT NOT NULL DEFAULT '',
  school     TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  active     INTEGER NOT NULL DEFAULT 1,
  parent_id  TEXT,
  parent_rel TEXT NOT NULL DEFAULT '',                               -- 與學員的關係
  is_test    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, id),
  FOREIGN KEY (team_id, parent_id) REFERENCES parents(team_id, id)
);
CREATE INDEX students_parent ON students(team_id, parent_id);

-- 增加堂數：kind = pay 是繳費，adjust 是手動調整（可為負數）
CREATE TABLE payments (
  team_id    TEXT NOT NULL REFERENCES teams(id),
  id         TEXT NOT NULL,
  student_id TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('pay', 'adjust')),
  plan_id    TEXT NOT NULL DEFAULT '',
  plan_name  TEXT NOT NULL DEFAULT '',                               -- 繳費當時的方案名稱
  lessons    INTEGER NOT NULL CHECK (lessons <> 0),
  amount     INTEGER NOT NULL DEFAULT 0,
  paid_on    TEXT NOT NULL,
  method     TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  is_test    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, id),
  FOREIGN KEY (team_id, student_id) REFERENCES students(team_id, id)
);
CREATE INDEX payments_student ON payments(team_id, student_id);

-- 每次上課一筆；同一課程同一天只能有一筆
CREATE TABLE sessions (
  team_id   TEXT NOT NULL REFERENCES teams(id),
  id        TEXT NOT NULL,
  course_id TEXT NOT NULL,
  held_on   TEXT NOT NULL,
  is_test   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (team_id, id),
  UNIQUE (team_id, course_id, held_on),
  FOREIGN KEY (team_id, course_id) REFERENCES courses(team_id, id)
);

-- 誰有來上課；一列扣一堂，主鍵保證不會重複扣
CREATE TABLE attendance (
  team_id    TEXT NOT NULL,
  session_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  PRIMARY KEY (team_id, session_id, student_id),
  FOREIGN KEY (team_id, session_id) REFERENCES sessions(team_id, id) ON DELETE CASCADE,
  FOREIGN KEY (team_id, student_id) REFERENCES students(team_id, id)
);
CREATE INDEX attendance_student ON attendance(team_id, student_id);

-- 通知家長的紀錄；paid 與 lessons_left 是通知當時的數字
CREATE TABLE notices (
  id           INTEGER PRIMARY KEY,
  team_id      TEXT NOT NULL,
  student_id   TEXT NOT NULL,
  sent_on      TEXT NOT NULL,
  paid         INTEGER NOT NULL,
  lessons_left INTEGER NOT NULL,
  cancelled    INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (team_id, student_id) REFERENCES students(team_id, id) ON DELETE CASCADE
);
CREATE INDEX notices_student ON notices(team_id, student_id, id);

-- 剩餘堂數永遠由紀錄算出，不另外存
CREATE VIEW student_balance AS
SELECT s.team_id, s.id AS student_id, s.name,
  COALESCE((SELECT SUM(p.lessons) FROM payments p WHERE p.team_id = s.team_id AND p.student_id = s.id), 0)
  - (SELECT COUNT(*) FROM attendance a WHERE a.team_id = s.team_id AND a.student_id = s.id) AS lessons_left
FROM students s;

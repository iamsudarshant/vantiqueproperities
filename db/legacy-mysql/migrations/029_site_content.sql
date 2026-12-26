-- 029: Site content for go-live (owner request 2026-11-18): company/legal settings, careers openings, blog posts,
-- and a subject line on enquiries (the Contact us form reuses the enquiry flow). Additive only.

-- Admin-editable company details (legal entity, address, contacts, grievance officer, registrations, social links).
-- One row per key; a missing/blank value is never shown publicly. Keys are validated in src/lib/content/settings-schema.ts.
CREATE TABLE IF NOT EXISTS site_settings (
  setting_key  VARCHAR(64)  NOT NULL PRIMARY KEY,
  value        TEXT         NULL,
  updated_by   BIGINT UNSIGNED NULL,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_site_settings_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Careers openings (admin CRUD). Only status = 'open' is public.
CREATE TABLE IF NOT EXISTS career_openings (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title            VARCHAR(160) NOT NULL,
  location         VARCHAR(160) NULL,
  employment_type  ENUM('full_time','part_time','contract','internship') NOT NULL DEFAULT 'full_time',
  summary          VARCHAR(400) NULL,
  body_md          MEDIUMTEXT   NULL,
  status           ENUM('draft','open','closed') NOT NULL DEFAULT 'draft',
  sort_order       INT NOT NULL DEFAULT 0,
  created_by       BIGINT UNSIGNED NULL,
  updated_by       BIGINT UNSIGNED NULL,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_career_status (status, sort_order),
  CONSTRAINT fk_career_created FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_career_updated FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Blog posts (admin CRUD). Body is Markdown rendered without raw HTML. A cover image needs a rights type + credit line.
CREATE TABLE IF NOT EXISTS blog_posts (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  slug            VARCHAR(160) NOT NULL,
  title           VARCHAR(200) NOT NULL,
  excerpt         VARCHAR(400) NULL,
  body_md         MEDIUMTEXT   NOT NULL,
  author_name     VARCHAR(120) NULL,
  status          ENUM('draft','published') NOT NULL DEFAULT 'draft',
  published_at    DATETIME NULL,
  cover_key       VARCHAR(300) NULL,
  cover_url       VARCHAR(600) NULL,
  cover_width     INT UNSIGNED NULL,
  cover_height    INT UNSIGNED NULL,
  cover_alt       VARCHAR(250) NULL,
  cover_credit    VARCHAR(300) NULL,
  cover_rights    ENUM('owned','licensed','public_domain','cc_licence','permission') NULL,
  created_by      BIGINT UNSIGNED NULL,
  updated_by      BIGINT UNSIGNED NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_blog_slug (slug),
  KEY ix_blog_status (status, published_at),
  CONSTRAINT chk_blog_published CHECK (status <> 'published' OR published_at IS NOT NULL),
  CONSTRAINT chk_blog_cover_credit CHECK (cover_url IS NULL OR (cover_credit IS NOT NULL AND cover_rights IS NOT NULL)),
  CONSTRAINT fk_blog_created FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_blog_updated FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Contact-us messages are stored as enquiries; keep their subject line.
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS subject VARCHAR(150) NULL AFTER enquiry_type;

-- Two DRAFT guidance posts for the owner to review (never published here; no statistics or invented facts).
INSERT IGNORE INTO blog_posts (slug, title, excerpt, body_md, author_name, status) VALUES
('how-to-check-a-maharera-registration',
 'How to check a MahaRERA registration',
 'A step-by-step guide to looking up a project on the official MahaRERA website before you pay a booking amount.',
 '> **Draft for review.** Check every step against the current MahaRERA website before publishing; the portal layout changes from time to time.\n\nEvery real-estate project in Maharashtra that must be registered under the Real Estate (Regulation and Development) Act, 2016 gets a registration number from MahaRERA. Checking that number yourself is one of the simplest things you can do before paying any money.\n\n## 1. Get the registration number from the promoter\n\nAsk the developer or agent for the MahaRERA registration number of the exact project, phase or wing you are considering. Large projects are often registered in several phases, each with its own number. Advertisements for a registered project are expected to show the number.\n\n## 2. Search on the official MahaRERA website\n\nGo to the official MahaRERA website and use its project search. Enter the registration number exactly as given. Make sure you are on the official government site and not a look-alike page.\n\n## 3. Compare what you see with what you were told\n\nOn the project page, compare:\n\n- the **promoter name** with the company you are dealing with;\n- the **project name, phase and address** with the brochure;\n- the **proposed completion date**, and whether it has been extended;\n- the **building and apartment details** (number of floors, carpet areas) with what you are being offered.\n\n## 4. Read the documents section\n\nThe registration usually lists documents such as approvals, a title report and periodic progress updates. Read what is available, and note anything that is missing so you can ask the promoter about it.\n\n## 5. Look for complaints and orders\n\nCheck whether the page lists complaints, orders or appeals relating to the project. A complaint is not proof of wrongdoing, but it is worth understanding before you commit.\n\n## 6. Ask a professional\n\nA registration check is a starting point, not full due diligence. For a purchase, consider having a lawyer review the title and the agreement for sale.\n\nOn Vantique Properties, each project page shows the registration details we have assessed, with the source and date of every fact. Always confirm the current position on the official MahaRERA website.',
 NULL, 'draft'),
('what-our-risk-score-means',
 'What our risk score means (and what it does not)',
 'How the Vantique Properties risk assessment is put together, why missing information counts against a project, and why it is not advice.',
 '> **Draft for review.** Confirm the wording with the team before publishing.\n\nSome project pages on Vantique Properties show a **risk assessment**. This post explains, in plain language, how it works.\n\n## Eight areas, each scored from 0 to 100\n\nThe assessment looks at eight areas: land and title; legal and litigation; promoter financial health; regulatory approvals; construction and possession; financial encumbrances; building, unit and parking details; and location and environment. Each area is built from a fixed list of checks, and a higher score means more risk.\n\n## Missing information is never treated as good news\n\nIf we could not find or read the information for a check, that check counts as a middle score of 50, never as 0. A project with little information therefore cannot come out as low risk.\n\n## Coverage tells you how much we could check\n\nNext to the score we show **coverage**: the share of checks for which we actually had information. A low coverage means the score rests on little evidence, and you should read it with that in mind.\n\n## Bands\n\nThe overall score is shown as a band: Low (0 to 19), Moderate (20 to 39), High (40 to 59), Very high (60 to 79) or Critical (80 to 100). A single serious fact, such as a severe legal issue, can raise an area\'s score on its own, so it cannot be averaged away by good results elsewhere.\n\n## What it is not\n\nThe risk assessment is information, not legal, financial or investment advice. It is based on public sources, including a manual assessment of the official MahaRERA website, and may not reflect the latest position. Please verify independently with the official authorities, and take professional advice, before making any decision.',
 NULL, 'draft');

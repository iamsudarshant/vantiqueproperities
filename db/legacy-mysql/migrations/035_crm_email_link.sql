-- 035_crm_email_link.sql
-- Catch-up for the 032_crm buyer backfill. 032 created email-only buyers only for emails no buyer had yet, but then
-- linked email-only enquiries only to buyers with `phone IS NULL`. An enquiry with no valid E.164 phone whose email
-- belongs to a phone-keyed buyer was therefore left with buyer_id NULL. This links every such enquiry to the buyer
-- with that email (live before archived, email-only before phone-keyed, then the lowest id), the same rule
-- lib/crm/buyers.ts findOrCreateBuyer now uses at runtime, and adds the matching buyer_projects rows.
-- Data-only, additive and re-runnable: it only fills buyer_id where it is NULL and inserts missing links; nothing is
-- deleted or overwritten. Rollback: none needed (to undo, set buyer_id back to NULL for the enquiries listed in a
-- `npm run db:backup` taken before running it).

UPDATE enquiries e
  JOIN (
    SELECT x.email,
           (SELECT b2.id FROM buyers b2 WHERE b2.email = x.email
             ORDER BY b2.deleted_at IS NOT NULL, b2.phone IS NOT NULL, b2.id LIMIT 1) AS id
      FROM (SELECT DISTINCT email FROM buyers WHERE email IS NOT NULL) x
  ) m ON m.email = e.email
   SET e.buyer_id = m.id, e.updated_at = e.updated_at
 WHERE e.buyer_id IS NULL AND e.status <> 'spam' AND e.email IS NOT NULL;

INSERT IGNORE INTO buyer_projects (buyer_id, project_id, relation, created_at)
SELECT e.buyer_id, e.project_id, 'interested', MIN(e.created_at)
  FROM enquiries e
 WHERE e.buyer_id IS NOT NULL AND e.project_id IS NOT NULL AND e.email IS NOT NULL
   AND (e.phone IS NULL OR NOT e.phone REGEXP '^\\+[1-9][0-9]{7,14}$')
 GROUP BY e.buyer_id, e.project_id;

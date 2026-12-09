-- Rooms saved as clean or inspected were shown ready on the board, while the report
-- left the job open when the status was inspected or no cleaner was assigned.
-- Close those jobs from the last status saved for that room on that work day.
UPDATE housekeeping_room_assignments AS assignment
SET completed_at = latest.created_at,
    updated_at = NOW()
FROM (
  SELECT DISTINCT ON (hotel_tenant_id, entity_id, changes->>'workDate')
    hotel_tenant_id,
    entity_id AS room_id,
    (changes->>'workDate')::date AS work_date,
    created_at,
    changes->'after'->>'cleanliness' AS cleanliness
  FROM audit_logs
  WHERE module = 'housekeeping'
    AND action = 'STATUS_CHANGE'
    AND entity_id IS NOT NULL
    AND changes->>'workDate' ~ '^\d{4}-\d{2}-\d{2}$'
    AND changes->'after'->>'cleanliness' IS NOT NULL
  ORDER BY hotel_tenant_id, entity_id, changes->>'workDate', created_at DESC
) AS latest
WHERE assignment.hotel_tenant_id = latest.hotel_tenant_id
  AND assignment.room_id = latest.room_id
  AND assignment.work_date = latest.work_date
  AND assignment.completed_at IS NULL
  AND latest.cleanliness IN ('CLEAN', 'INSPECTED');

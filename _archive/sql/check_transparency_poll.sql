SELECT COUNT(*) AS total_responses, COUNT(DISTINCT user_id) AS distinct_users
FROM poll_responses
WHERE poll_id = '3c04e512-f90d-4175-a30f-cac8e8f044cf';

SELECT p.id, p.full_name, COUNT(pr.id) AS answers_count, MAX(pr.created_at) AS last_answer
FROM profiles p
JOIN poll_responses pr ON pr.user_id = p.id
WHERE pr.poll_id = '3c04e512-f90d-4175-a30f-cac8e8f044cf'
  AND p.full_name LIKE '%مسلم عقيل%'
GROUP BY p.id, p.full_name;

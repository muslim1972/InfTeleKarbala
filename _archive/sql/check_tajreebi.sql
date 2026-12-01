SELECT id, title, is_active, is_deleted, category, allow_general_comment, created_at
FROM polls
ORDER BY created_at DESC
LIMIT 10;

SELECT p.title, q.id AS q_id, q.question_text, q.has_comment, q.comment_label, q.comment_required,
       o.id AS o_id, o.option_text, o.has_reason, o.reason_required
FROM polls p
JOIN poll_questions q ON q.poll_id = p.id
JOIN poll_options o ON o.question_id = q.id
WHERE p.title LIKE '%تجريبي%'
ORDER BY q.order_index, o.order_index;

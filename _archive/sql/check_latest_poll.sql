SELECT p.title, q.question_text, o.option_text, o.has_reason, o.reason_required
FROM polls p
JOIN poll_questions q ON q.poll_id = p.id
JOIN poll_options o ON o.question_id = q.id
WHERE p.title LIKE '%لغغا%'
ORDER BY q.order_index, o.order_index;

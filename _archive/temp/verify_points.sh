docker exec -i supabase-db psql -U postgres -d postgres -c "SELECT month, month_label, amount, total_points FROM official_incentive_payouts WHERE job_number = '103130486' ORDER BY month;"
docker exec -i supabase-db psql -U postgres -d postgres -c "SELECT month, count(*), count(total_points) FROM official_incentive_payouts WHERE year = 2026 GROUP BY month ORDER BY month;"

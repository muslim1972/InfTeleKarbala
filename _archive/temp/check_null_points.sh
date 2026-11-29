docker exec -i supabase-db psql -U postgres -d postgres -c "SELECT job_number, employee_name FROM official_incentive_payouts WHERE year = 2026 AND month = 6 AND total_points IS NULL LIMIT 10;"

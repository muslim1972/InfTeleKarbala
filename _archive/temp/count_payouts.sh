docker exec -i supabase-db psql -U postgres -d postgres -c "SELECT month, count(*) FROM official_incentive_payouts WHERE year = 2026 GROUP BY month ORDER BY month;"

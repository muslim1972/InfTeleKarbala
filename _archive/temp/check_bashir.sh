docker exec -i supabase-db psql -U postgres -d postgres -c "SELECT month, month_label, amount FROM official_incentive_payouts WHERE job_number = '103130837' ORDER BY month;"

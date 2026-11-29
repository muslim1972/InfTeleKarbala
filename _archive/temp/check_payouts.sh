docker exec -i supabase-db psql -U postgres -d postgres -c "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'official_incentive_payouts';"
docker exec -i supabase-db psql -U postgres -d postgres -c "SELECT * FROM official_incentive_payouts WHERE job_number = '103130486' LIMIT 5;"

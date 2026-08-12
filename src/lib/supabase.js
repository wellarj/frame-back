const { createClient } = require('@supabase/supabase-js');

// Cliente com Service Role Key — bypassa RLS, usado apenas no backend
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession:   false,
    },
  }
);

module.exports = supabaseAdmin;

const { createClient } = require('@supabase/supabase-js');

/**
 * Middleware de autenticação.
 * Valida o Bearer Token usando um cliente temporário do Supabase,
 * garantindo suporte nativo a tokens ES256/RS256 e HS256.
 */
module.exports = async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token de autenticação não fornecido.' });
    }

    const token = authHeader.split(' ')[1];

    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não configurados no servidor.');
    }

    // Criamos um cliente temporário usando a Service Role Key para passar pelo gateway Kong (apikey),
    // mas sobrescrevemos o cabeçalho Authorization global com o token do usuário.
    const tempClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      },
      global: {
        headers: {
          Authorization: `Bearer ${token}`
        }
      }
    });

    const { data: { user }, error } = await tempClient.auth.getUser();

    if (error || !user) {
      console.error('[AUTH ERROR]', error?.message || 'Usuário não encontrado');
      return res.status(401).json({ error: 'Token inválido ou expirado.', code: 'TOKEN_INVALID' });
    }

    req.user = {
      id:    user.id,
      email: user.email,
      role:  user.role,
    };

    next();
  } catch (err) {
    console.error('[AUTH EXCEPTION]', err.message);
    return res.status(500).json({ error: 'Erro interno na autenticação.' });
  }
};


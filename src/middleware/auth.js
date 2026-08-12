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

    if (!process.env.SUPABASE_URL) {
      throw new Error('SUPABASE_URL não configurada no servidor.');
    }

    // Criamos um cliente temporário usando o próprio token do usuário.
    // Isso evita conflitos de cabeçalhos do Service Role Key no GoTrue.
    const tempClient = createClient(process.env.SUPABASE_URL, token, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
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


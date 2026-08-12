const supabase = require('../lib/supabase');

/**
 * Middleware de autenticação.
 * Valida o Bearer Token usando o cliente Supabase,
 * garantindo suporte a todos os algoritmos (HS256, RS256, ES256)
 * e injeta `req.user` com os dados do usuário autenticado.
 */
module.exports = async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Token de autenticação não fornecido.' });
    }

    const token = authHeader.split(' ')[1];

    // Utiliza o cliente Supabase para validar o token de forma segura
    // Isso resolve automaticamente problemas com assinaturas ES256/RS256 vs HS256
    const { data: { user }, error } = await supabase.auth.getUser(token);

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


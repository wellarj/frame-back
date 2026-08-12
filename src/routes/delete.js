const express    = require('express');
const authenticate = require('../middleware/auth');
const supabase     = require('../lib/supabase');

const router = express.Router();

// ─── DELETE /api/videos/:videoId ───────────────────────────
/**
 * Deleta um vídeo e todos os seus frames (Storage + DB).
 * Verifica ownership antes de deletar.
 */
router.delete('/videos/:videoId', authenticate, async (req, res) => {
  const { videoId } = req.params;
  const userId      = req.user.id;

  try {
    // Verifica ownership
    const { data: video, error: videoErr } = await supabase
      .from('videos')
      .select('id, user_id, file_path, status')
      .eq('id', videoId)
      .single();

    if (videoErr || !video) {
      return res.status(404).json({ error: 'Vídeo não encontrado.' });
    }

    if (video.user_id !== userId) {
      return res.status(403).json({ error: 'Acesso negado: você não é o dono deste vídeo.' });
    }

    if (video.status === 'processing') {
      return res.status(409).json({ error: 'Não é possível deletar um vídeo em processamento.' });
    }

    // 1. Busca todos os frames do vídeo
    const { data: frames } = await supabase
      .from('frames')
      .select('file_path')
      .eq('video_id', videoId);

    // 2. Deleta frames do Storage
    if (frames && frames.length > 0) {
      const framePaths = frames.map(f => f.file_path);

      // Remove em lotes de 100 (limite do Supabase Storage)
      for (let i = 0; i < framePaths.length; i += 100) {
        const batch = framePaths.slice(i, i + 100);
        await supabase.storage.from('frames').remove(batch);
      }
    }

    // 3. Deleta registros de frames do DB (cascade via FK, mas fazemos explicitamente)
    await supabase.from('frames').delete().eq('video_id', videoId);

    // 4. Deleta vídeo do Storage
    if (video.file_path) {
      await supabase.storage.from('videos').remove([video.file_path]);
    }

    // 5. Deleta registro do vídeo do DB
    await supabase.from('videos').delete().eq('id', videoId);

    res.json({ message: 'Vídeo e frames deletados com sucesso.', videoId });

  } catch (err) {
    console.error('[DELETE VIDEO]', err);
    res.status(500).json({ error: 'Erro ao deletar vídeo.' });
  }
});

// ─── DELETE /api/frames/:frameId ───────────────────────────
/**
 * Deleta um frame individual (Storage + DB).
 * Verifica ownership antes de deletar.
 */
router.delete('/frames/:frameId', authenticate, async (req, res) => {
  const { frameId } = req.params;
  const userId      = req.user.id;

  try {
    // Verifica ownership
    const { data: frame, error: frameErr } = await supabase
      .from('frames')
      .select('id, user_id, file_path, video_id')
      .eq('id', frameId)
      .single();

    if (frameErr || !frame) {
      return res.status(404).json({ error: 'Frame não encontrado.' });
    }

    if (frame.user_id !== userId) {
      return res.status(403).json({ error: 'Acesso negado: você não é o dono deste frame.' });
    }

    // Deleta do Storage
    if (frame.file_path) {
      await supabase.storage.from('frames').remove([frame.file_path]);
    }

    // Deleta do DB
    await supabase.from('frames').delete().eq('id', frameId);

    // Atualiza frame_count do vídeo pai
    const { count } = await supabase
      .from('frames')
      .select('id', { count: 'exact', head: true })
      .eq('video_id', frame.video_id);

    await supabase
      .from('videos')
      .update({ frame_count: count || 0 })
      .eq('id', frame.video_id);

    res.json({ message: 'Frame deletado com sucesso.', frameId });

  } catch (err) {
    console.error('[DELETE FRAME]', err);
    res.status(500).json({ error: 'Erro ao deletar frame.' });
  }
});

module.exports = router;

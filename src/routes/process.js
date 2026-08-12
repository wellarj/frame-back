const express    = require('express');
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
const ffmpeg     = require('fluent-ffmpeg');
const fs         = require('fs');
const os         = require('os');
const path       = require('path');
const { v4: uuidv4 } = require('uuid');
const authenticate   = require('../middleware/auth');
const supabase       = require('../lib/supabase');

ffmpeg.setFfmpegPath(ffmpegPath);

const router = express.Router();
const MAX_FPS = parseFloat(process.env.MAX_FPS) || 10;

// ─── Helpers ───────────────────────────────────────────────

/** Obtém uma URL assinada para download de um arquivo do Storage */
async function getSignedUrl(bucket, filePath) {
  const { data, error } = await supabase.storage
    .from(bucket)
    .createSignedUrl(filePath, 3600); // válida por 1h
  if (error) throw new Error(`Erro ao gerar URL assinada: ${error.message}`);
  return data.signedUrl;
}

/** Baixa um arquivo de uma URL e salva em disco */
async function downloadFile(url, destPath) {
  const fetch = (await import('node-fetch')).default;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Falha ao baixar arquivo: ${response.statusText}`);
  const buffer = await response.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(buffer));
}

/** Faz upload de um arquivo para o Supabase Storage */
async function uploadFrame(bucket, storagePath, localPath) {
  const fileBuffer = fs.readFileSync(localPath);
  const { error } = await supabase.storage
    .from(bucket)
    .upload(storagePath, fileBuffer, {
      contentType:    'image/jpeg',
      cacheControl:   '3600',
      upsert:         true,
    });
  if (error) throw new Error(`Erro ao fazer upload do frame: ${error.message}`);
}

/** Extrai frames de um vídeo usando FFmpeg */
function extractFrames(inputPath, outputDir, fps) {
  return new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .outputOptions([
        `-vf fps=${fps}`,
        '-q:v 2',               // qualidade JPEG (2 = alta qualidade)
        '-frames:v 9999',        // máximo de frames
      ])
      .output(path.join(outputDir, 'frame_%06d.jpg'))
      .on('end', resolve)
      .on('error', reject)
      .run();
  });
}

/** Obtém a duração do vídeo em segundos */
function getVideoDuration(inputPath) {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(inputPath, (err, metadata) => {
      if (err) return reject(err);
      resolve(metadata.format.duration || 0);
    });
  });
}

/** Remove frames antigos de um vídeo no Storage e no DB */
async function deleteOldFrames(videoId, userId) {
  // Busca paths dos frames antigos
  const { data: oldFrames } = await supabase
    .from('frames')
    .select('file_path')
    .eq('video_id', videoId);

  if (oldFrames && oldFrames.length > 0) {
    const paths = oldFrames.map(f => f.file_path);
    await supabase.storage.from('frames').remove(paths);
    await supabase.from('frames').delete().eq('video_id', videoId);
  }
}

// ─── POST /api/process ─────────────────────────────────────
/**
 * Body: { videoId: string, fps: number }
 * Fluxo:
 * 1. Valida token e ownership do vídeo
 * 2. Baixa o vídeo do Supabase Storage para um dir temporário
 * 3. Extrai frames com FFmpeg
 * 4. Faz upload de cada frame para o bucket "frames"
 * 5. Insere registros na tabela frames
 * 6. Atualiza status do vídeo para "completed"
 * 7. Limpa arquivos temporários
 */
router.post('/', authenticate, async (req, res) => {
  const { videoId, fps: rawFps } = req.body;
  const userId = req.user.id;

  // ── Validação de input ────────────────────────────────────
  if (!videoId) {
    return res.status(400).json({ error: 'videoId é obrigatório.' });
  }

  const fps = Math.min(Math.max(parseFloat(rawFps) || 1, 0.1), MAX_FPS);

  // ── Verificação de ownership ──────────────────────────────
  const { data: video, error: videoErr } = await supabase
    .from('videos')
    .select('id, user_id, file_path, status, fps_rate')
    .eq('id', videoId)
    .single();

  if (videoErr || !video) {
    return res.status(404).json({ error: 'Vídeo não encontrado.' });
  }

  if (video.user_id !== userId) {
    return res.status(403).json({ error: 'Acesso negado: você não é o dono deste vídeo.' });
  }

  if (video.status === 'processing') {
    return res.status(409).json({ error: 'Vídeo já está sendo processado.' });
  }

  // ── Atualiza status para "processing" ─────────────────────
  await supabase
    .from('videos')
    .update({ status: 'processing', fps_rate: fps, error_msg: null })
    .eq('id', videoId);

  // Responde imediatamente ao cliente — processamento assíncrono
  res.json({
    message: 'Processamento iniciado.',
    videoId,
    fps,
  });

  // ── Processamento assíncrono ──────────────────────────────
  const tmpDir = path.join(os.tmpdir(), `framevault_${uuidv4()}`);
  const framesDir = path.join(tmpDir, 'frames');

  try {
    fs.mkdirSync(tmpDir,    { recursive: true });
    fs.mkdirSync(framesDir, { recursive: true });

    // 1. Deleta frames antigos (re-processamento)
    await deleteOldFrames(videoId, userId);

    // 2. Gera URL assinada e baixa o vídeo
    const signedUrl  = await getSignedUrl('videos', video.file_path);
    const videoLocal = path.join(tmpDir, 'input_video');
    console.log(`[PROCESS] Baixando vídeo ${videoId}...`);
    await downloadFile(signedUrl, videoLocal);

    // 3. Obtém duração
    const duration = await getVideoDuration(videoLocal);

    // 4. Extrai frames
    console.log(`[PROCESS] Extraindo frames a ${fps} FPS...`);
    await extractFrames(videoLocal, framesDir, fps);

    // 5. Lista frames extraídos
    const frameFiles = fs.readdirSync(framesDir)
      .filter(f => f.endsWith('.jpg'))
      .sort();

    console.log(`[PROCESS] ${frameFiles.length} frames extraídos. Fazendo upload...`);

    // 6. Faz upload de cada frame e cria registros no DB em lotes
    const frameRecords = [];
    const BATCH_SIZE   = 10;

    for (let i = 0; i < frameFiles.length; i++) {
      const fileName    = frameFiles[i];
      const localPath   = path.join(framesDir, fileName);
      const storagePath = `${userId}/${videoId}/${fileName}`;

      await uploadFrame('frames', storagePath, localPath);

      frameRecords.push({
        video_id:     videoId,
        user_id:      userId,
        file_path:    storagePath,
        frame_number: i + 1,
        is_favorite:  false,
      });

      // Insere em lotes para não sobrecarregar
      if (frameRecords.length >= BATCH_SIZE || i === frameFiles.length - 1) {
        const batch = frameRecords.splice(0, frameRecords.length);
        const { error: insertErr } = await supabase.from('frames').insert(batch);
        if (insertErr) throw new Error(`Erro ao inserir frames: ${insertErr.message}`);
      }
    }

    // 7. Atualiza vídeo como "completed"
    await supabase
      .from('videos')
      .update({
        status:      'completed',
        frame_count: frameFiles.length,
        duration:    Math.round(duration * 100) / 100,
        fps_rate:    fps,
      })
      .eq('id', videoId);

    console.log(`[PROCESS] ✅ Vídeo ${videoId} processado com sucesso. ${frameFiles.length} frames.`);

  } catch (err) {
    console.error(`[PROCESS] ❌ Erro no processamento do vídeo ${videoId}:`, err.message);

    // Atualiza status para "failed"
    await supabase
      .from('videos')
      .update({ status: 'failed', error_msg: err.message })
      .eq('id', videoId);

  } finally {
    // Limpa arquivos temporários
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  }
});

module.exports = router;

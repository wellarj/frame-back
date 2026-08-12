<?php
/**
 * FrameVault — Cron de Limpeza Automática (PHP)
 * 
 * Este script remove vídeos e frames não favoritados com mais de 24 horas.
 * Deve ser configurado para rodar periodicamente (ex: a cada hora ou diariamente) via cron job.
 */

// ─── Configurações ──────────────────────────────────────────
define('SUPABASE_URL', 'https://glqsmiuhzyilxxdhlyga.supabase.co');
define('SUPABASE_KEY', 'SUA_SUPABASE_SERVICE_ROLE_KEY_AQUI'); // Use a Service Role Key para ter permissão de admin (bypassar RLS)

// Tempo limite em segundos (24 horas = 86400 segundos)
define('RETENTION_PERIOD', 86400);

// Cabeçalhos padrão para a API do Supabase
$headers = [
    'apikey: ' . SUPABASE_KEY,
    'Authorization: Bearer ' . SUPABASE_KEY,
    'Content-Type: application/json',
    'Prefer: return=representation'
];

echo "=== Iniciando cron de limpeza " . date('Y-m-d H:i:s') . " ===\n";

// 1. Calcular a data limite (UTC)
$cutoff_time = gmdate('Y-m-d\TH:i:s\Z', time() - RETENTION_PERIOD);
echo "Buscando registros criados antes de (UTC): $cutoff_time\n";

// 2. Buscar vídeos com mais de 24h
$videos_url = SUPABASE_URL . "/rest/v1/videos?created_at=lt." . urlencode($cutoff_time);
$ch = curl_init($videos_url);
curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
$response = curl_exec($ch);
$http_code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

if ($http_code !== 200) {
    die("Erro ao buscar vídeos ($http_code): $response\n");
}

$videos = json_decode($response, true);
echo "Encontrados " . count($videos) . " vídeos antigos para avaliar.\n";

foreach ($videos as $video) {
    $video_id = $video['id'];
    $video_path = $video['file_path'];
    echo "\nProcessonic vídeo: {$video['title']} ($video_id)\n";

    // A. Buscar frames do vídeo
    $frames_url = SUPABASE_URL . "/rest/v1/frames?video_id=eq.$video_id";
    $ch = curl_init($frames_url);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    $frames_response = curl_exec($ch);
    curl_close($ch);

    $frames = json_decode($frames_response, true) ?: [];
    
    $favorites = [];
    $non_favorites = [];

    foreach ($frames as $frame) {
        if ($frame['is_favorite'] == true) {
            $favorites[] = $frame;
        } else {
            $non_favorites[] = $frame;
        }
    }

    echo "- Total de frames: " . count($frames) . " (" . count($favorites) . " favoritos, " . count($non_favorites) . " normais)\n";

    // B. Excluir frames não favoritados (Storage e DB)
    if (count($non_favorites) > 0) {
        $files_to_delete = array_map(function($f) { return $f['file_path']; }, $non_favorites);
        
        // 1. Apagar do Storage
        delete_from_storage('frames', $files_to_delete);

        // 2. Apagar da tabela frames
        $del_frames_url = SUPABASE_URL . "/rest/v1/frames?video_id=eq.$video_id&is_favorite=eq.false";
        make_request($del_frames_url, 'DELETE');
        echo "- Frames não favoritados apagados da base e storage.\n";
    }

    // C. Tratar o vídeo original
    // Apaga o arquivo de vídeo original do Storage para liberar espaço
    if (!empty($video_path)) {
        delete_from_storage('videos', [$video_path]);
        echo "- Arquivo de vídeo original removido do storage para economizar espaço.\n";
    }

    // D. Tratar o registro do vídeo
    if (count($favorites) === 0) {
        // Se NÃO há favoritos, apaga o registro do vídeo completamente
        $del_video_url = SUPABASE_URL . "/rest/v1/videos?id=eq.$video_id";
        make_request($del_video_url, 'DELETE');
        echo "- Sem frames favoritos: registro do vídeo deletado da base.\n";
    } else {
        // Se HÁ favoritos, mantém o registro do vídeo (já que os frames favoritados dependem dele),
        // mas atualiza o status para finalizado ou nulo para refletir que o vídeo original já foi apagado.
        $update_video_url = SUPABASE_URL . "/rest/v1/videos?id=eq.$video_id";
        make_request($update_video_url, 'PATCH', [
            'file_path' => '', // remove referência ao arquivo já deletado
            'status' => 'completed'
        ]);
        echo "- Mantidos registros de frames favoritos e cabeçalho do vídeo.\n";
    }
}

echo "\n=== Cron finalizado com sucesso! ===\n";

// ─── Funções Auxiliares ──────────────────────────────────────

/** Executa uma requisição genérica na API Rest */
function make_request($url, $method = 'GET', $body = null) {
    global $headers;
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    if ($body) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    }
    $res = curl_exec($ch);
    curl_close($ch);
    return $res;
}

/** Exclui arquivos do Storage via API */
function delete_from_storage($bucket, $file_paths) {
    global $headers;
    
    // O endpoint de remoção em lote do Supabase espera um JSON com { prefixes: [...] }
    $url = SUPABASE_URL . "/storage/v1/object/$bucket";
    
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'DELETE');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode(['prefixes' => $file_paths]));
    
    $res = curl_exec($ch);
    $http_code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    
    return $http_code === 200;
}
?>

<?php
/**
 * Delfin Sauna — Telegram bot (oddiy PHP, cron). Kutubxona: sozlama, fayl ombori, Telegram API, xabar matnlari, buyruqlar.
 *
 * Ishlash tartibi:
 *   - Kassa dasturi (Delfin Sauna) har daqiqada receive.php ga holat nusxasini (JSON) yuboradi — data/snapshot.json
 *   - Smena ochilganda/yopilganda dastur voqea yuboradi — navbatga (outbox) tushadi va ulangan chatlarga xabar bo'ladi
 *   - cron.php (har daqiqada) Telegramdan buyruqlarni oladi (getUpdates), snapshot asosida javob beradi va navbatni yuboradi
 * PHP 7.2+ (curl bo'lsa curl, bo'lmasa file_get_contents). Tashqi kutubxona yo'q.
 */

function cfg()
{
    static $c = null;
    if ($c === null) {
        if (isset($GLOBALS['BOT_CONFIG']) && is_array($GLOBALS['BOT_CONFIG'])) {
            $c = $GLOBALS['BOT_CONFIG'];
        } else {
            $f = __DIR__ . '/config.php';
            if (!is_file($f)) {
                http_response_code(500);
                echo "config.php topilmadi (config.example.php dan nusxa oling)\n";
                exit(1);
            }
            $c = require $f;
        }
        date_default_timezone_set(isset($c['timezone']) ? $c['timezone'] : 'Asia/Tashkent');
    }
    return $c;
}

/* ───────────── Fayl ombori (data/) ───────────── */

function data_path($name)
{
    $c = cfg();
    $dir = isset($c['data_dir']) ? $c['data_dir'] : (__DIR__ . '/data');
    if (!is_dir($dir)) {
        @mkdir($dir, 0775, true);
    }
    return rtrim($dir, '/\\') . DIRECTORY_SEPARATOR . $name;
}

function read_json($name, $default)
{
    $f = data_path($name);
    if (!is_file($f)) {
        return $default;
    }
    $j = json_decode((string) file_get_contents($f), true);
    return $j === null ? $default : $j;
}

function write_json($name, $data)
{
    $r = @file_put_contents(
        data_path($name),
        json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT),
        LOCK_EX
    );
    if ($r === false) {
        $GLOBALS['TG_SEND_ERR'] = 'fayl yozib bo\x27lmadi: ' . $name . ' (papka/fayl huquqini tekshiring)';
        return false;
    }
    return true;
}

/** Bir vaqtda bitta jarayon (cron ustma-ust tushsa ham xabar ikki marta ketmasin) */
function with_lock($name, $fn)
{
    $fp = fopen(data_path($name), 'c');
    if (!$fp) {
        return $fn();
    }
    flock($fp, LOCK_EX);
    try {
        return $fn();
    } finally {
        flock($fp, LOCK_UN);
        fclose($fp);
    }
}

/* ───────────── Telegram API ───────────── */

function tg($method, $params = array(), $timeout = 20)
{
    if (isset($GLOBALS['TG_STUB']) && is_callable($GLOBALS['TG_STUB'])) {
        return call_user_func($GLOBALS['TG_STUB'], $method, $params);
    }
    $url = 'https://api.telegram.org/bot' . cfg()['token'] . '/' . $method;
    $body = json_encode($params, JSON_UNESCAPED_UNICODE);
    $res = false;
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, array(
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_HTTPHEADER => array('Content-Type: application/json'),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $timeout,
        ));
        $res = curl_exec($ch);
        if ($res === false) {
            $GLOBALS['TG_LAST_ERR'] = 'curl: ' . curl_error($ch);
        }
        curl_close($ch);
    } else {
        $ctx = stream_context_create(array('http' => array(
            'method' => 'POST',
            'header' => "Content-Type: application/json\r\n",
            'content' => $body,
            'timeout' => $timeout,
            'ignore_errors' => true,
        )));
        $res = @file_get_contents($url, false, $ctx);
        if ($res === false) {
            $e = error_get_last();
            $GLOBALS['TG_LAST_ERR'] = 'http: ' . ($e ? $e['message'] : 'ulanib bo\'lmadi');
        }
    }
    if (!is_string($res)) {
        return null;
    }
    $j = json_decode($res, true);
    return is_array($j) ? $j : null;
}

/** Xabar yuborish (4096 belgidan uzun bo'lsa qatorlar bo'yicha bo'lib). true — hammasi ketdi */
function send($chat, $text, $keyboard = null)
{
    $parts = array();
    $cur = '';
    foreach (explode("\n", $text) as $line) {
        if (strlen($cur) + strlen($line) + 1 > 3500 && $cur !== '') {
            $parts[] = $cur;
            $cur = '';
        }
        $cur .= ($cur === '' ? '' : "\n") . $line;
    }
    if ($cur !== '') {
        $parts[] = $cur;
    }
    $ok = true;
    foreach ($parts as $i => $p) {
        $params = array('chat_id' => $chat, 'text' => $p);
        if ($keyboard !== null && $i === count($parts) - 1) {
            $params['reply_markup'] = $keyboard;
        }
        $r = tg('sendMessage', $params);
        if (!$r || empty($r['ok'])) {
            $ok = false;
            $GLOBALS['TG_SEND_ERR'] = is_array($r) ? json_encode($r, JSON_UNESCAPED_UNICODE) : (isset($GLOBALS['TG_LAST_ERR']) ? $GLOBALS['TG_LAST_ERR'] : 'javob yoq');
        }
    }
    return $ok;
}

function main_keyboard()
{
    return array(
        'keyboard' => array(
            array(array('text' => '📊 Joriy smena'), array('text' => '🕒 Smenalar')),
            array(array('text' => '🚪 Xonalar'), array('text' => '🍺 Ostatka')),
            array(array('text' => '📈 Bugun')),
        ),
        'resize_keyboard' => true,
    );
}

/* ───────────── Matn formatlari ───────────── */

function money($n)
{
    return number_format((float) $n, 0, '', ' ');
}

function hm($ms)
{
    return date('H:i', intdiv((int) $ms, 1000));
}

function dm($ms)
{
    return date('d.m', intdiv((int) $ms, 1000));
}

function dur($ms)
{
    $m = max(0, intdiv((int) $ms, 60000));
    return intdiv($m, 60) . ' soat ' . ($m % 60) . ' daq';
}

function g($arr, $key, $default = 0)
{
    return isset($arr[$key]) ? $arr[$key] : $default;
}

/** Smena xulosasi qatorlari (joriy smena va yopilgan smena xabarida bir xil) */
function summary_lines($s)
{
    $m = g($s, 'byMethod', array());
    $L = array();
    $L[] = '💰 Jami tushum: ' . money(g($s, 'total'));
    $L[] = '   • Naqd: ' . money(g($m, 'cash'));
    if (g($s, 'debtCollected') > 0) {
        $L[] = '      ↳ shundan eski qarzlardan: ' . money($s['debtCollected']);
    }
    $L[] = '   • Click: ' . money(g($m, 'card'));
    $L[] = '   • Terminal: ' . money(g($m, 'terminal'));
    $L[] = '   • Qarz: ' . money(g($m, 'debt'));
    if (g($s, 'discounts') > 0) {
        $L[] = '🏷 Chegirma: ' . money($s['discounts']) . ' (' . g($s, 'discountCount') . ' ta chekdan)';
    }
    if (g($s, 'voidedCount') > 0) {
        $L[] = '↩️ Bekor qilingan: ' . $s['voidedCount'] . ' ta, qaytarilgan pul ' . money(g($s, 'refunds'));
    }
    if (g($s, 'expenses') > 0) {
        $L[] = '➖ Xarajat: ' . money($s['expenses']);
    }
    if (g($s, 'waiterPayouts') + g($s, 'kitchenPayouts') > 0) {
        $L[] = '➖ Berilgan pul: ofitsiantlarga ' . money(g($s, 'waiterPayouts')) . ', oshxonaga ' . money(g($s, 'kitchenPayouts'));
    }
    $L[] = '🧾 Hisoblar: xona ' . g($s, 'sessionsCount') . ' ta, bar ' . g($s, 'barSalesCount') . ' ta';
    return $L;
}

function shift_title($sh)
{
    $closed = isset($sh['closedAt']) && $sh['closedAt'] !== null;
    $L = '👤 Kassir: ' . g($sh, 'openedByName', '—');
    if ($closed && g($sh, 'closedByName', '') !== '' && $sh['closedByName'] !== g($sh, 'openedByName', '')) {
        $L .= ' → yopdi: ' . $sh['closedByName'];
    }
    if ($closed && !empty($sh['autoClosed'])) {
        $L .= ' (keyingi kassir smena ochgani uchun avtomatik yopildi)';
    }
    return $L;
}

/** Smena yopilganda yuboriladigan xabar */
function shift_closed_text($row)
{
    $sh = $row['shift'];
    $s = isset($row['summary']) ? $row['summary'] : array();
    $L = array();
    $L[] = '🔒 Smena №' . $sh['id'] . ' yopildi';
    $L[] = shift_title($sh);
    $L[] = '🕒 ' . dm($sh['openedAt']) . ' ' . hm($sh['openedAt']) . ' – ' . hm($sh['closedAt']) . ' (' . dur($sh['closedAt'] - $sh['openedAt']) . ')';
    $L[] = '';
    foreach (summary_lines($s) as $x) {
        $L[] = $x;
    }
    $L[] = '';
    $L[] = '💵 Kassada bo\'lishi kerak naqd: ' . money(g($s, 'expectedCash'));
    $L[] = '📤 Topshirilishi kerak: ' . money(g($s, 'expectedCash')) . ' so\'m';
    return implode("\n", $L);
}

function shift_opened_text($row)
{
    $sh = $row['shift'];
    return "🔓 Smena №" . $sh['id'] . " ochildi\n👤 Kassir: " . g($sh, 'openedByName', '—') . "\n🕒 " . dm($sh['openedAt']) . ' ' . hm($sh['openedAt']);
}

function shift_short($row)
{
    $sh = $row['shift'];
    $s = isset($row['summary']) ? $row['summary'] : array();
    $open = !isset($sh['closedAt']) || $sh['closedAt'] === null;
    $m = g($s, 'byMethod', array());
    return ($open ? '🟢' : '⚪️') . ' №' . $sh['id'] . ' · ' . g($sh, 'openedByName', '—') . ' · ' . dm($sh['openedAt']) . ' ' . hm($sh['openedAt'])
        . '–' . ($open ? 'hozir' : hm($sh['closedAt']))
        . "\n   Jami " . money(g($s, 'total')) . ' · naqd ' . money(g($m, 'cash')) . ' · Click ' . money(g($m, 'card'))
        . ' · terminal ' . money(g($m, 'terminal')) . ' · qarz ' . money(g($m, 'debt'))
        . "\n   Topshirilishi kerak: " . money(g($s, 'expectedCash'));
}

function stale_note($snap)
{
    $age = time() - (int) g($snap, 'received_at', 0);
    if ($age > 600) {
        return "\n\n⚠️ Ma'lumot " . intdiv($age, 60) . " daqiqa oldingi — kassa dasturi o'chiq yoki internetsiz bo'lishi mumkin.";
    }
    return '';
}

function no_data_text()
{
    return "Hali ma'lumot kelmagan.\nKassa dasturida Sozlamalar → Telegram bot bo'limini to'ldiring.";
}

function cmd_help()
{
    return "Delfin Sauna boti. Tugmalar:\n"
        . "📊 Joriy smena — hozirgi smena va kassa\n"
        . "🕒 Smenalar — oxirgi smenalar\n"
        . "🚪 Xonalar — qaysi xona ochiq, qancha pul\n"
        . "🍺 Ostatka — bar qoldig'i\n"
        . "📈 Bugun — kunlik hisobot (matn ko'rinishida: /matn)\n"
        . "/chiqish — botdan chiqish (xabarlar to'xtaydi)\n\n"
        . "Smena yopilganda hisobot o'zi keladi.";
}

function cmd_current($snap)
{
    $row = isset($snap['shift']) ? $snap['shift'] : null;
    if (!$row) {
        return "🔴 Smena yopiq — hozir ochiq smena yo'q." . stale_note($snap);
    }
    $sh = $row['shift'];
    $L = array();
    $L[] = '🟢 Joriy smena №' . $sh['id'] . ' (ochiq)';
    $L[] = shift_title($sh);
    $L[] = '🕒 ' . dm($sh['openedAt']) . ' ' . hm($sh['openedAt']) . ' dan · ' . dur((g($snap, 'at', 0)) - $sh['openedAt']);
    $L[] = '';
    foreach (summary_lines(isset($row['summary']) ? $row['summary'] : array()) as $x) {
        $L[] = $x;
    }
    $L[] = '';
    $L[] = '💵 Kassada bo\'lishi kerak naqd: ' . money(g(g($row, 'summary', array()), 'expectedCash'));
    return implode("\n", $L) . stale_note($snap);
}

function cmd_shifts($snap)
{
    $rows = array_reverse(array_values(known_shifts($snap))); // yangisi tepada
    if (!$rows) {
        return "Hali smena ochilmagan." . stale_note($snap);
    }
    $L = array('🕒 Oxirgi smenalar:', '');
    foreach (array_slice($rows, 0, RECENT_SHIFTS) as $r) {
        $L[] = shift_short($r);
        $L[] = '';
    }
    return rtrim(implode("\n", $L)) . stale_note($snap);
}

function cmd_rooms($snap)
{
    $rooms = isset($snap['rooms']) ? $snap['rooms'] : array();
    $open = array_values(array_filter($rooms, function ($r) {
        return !empty($r['open']);
    }));
    $L = array('🚪 Xonalar: ' . count($open) . ' ta band, ' . (count($rooms) - count($open)) . " ta bo'sh", '');
    $sum = 0;
    foreach ($open as $r) {
        $sum += g($r, 'total');
        $L[] = '🔵 ' . $r['name'] . ' — ' . g($r, 'guests') . ' kishi · ' . dur(g($snap, 'at', 0) - g($r, 'openedAt', g($snap, 'at', 0)))
            . ' · ' . money(g($r, 'total')) . (!empty($r['waiter']) ? ' · ' . $r['waiter'] : '');
    }
    foreach ($rooms as $r) {
        if (empty($r['open'])) {
            $L[] = '⚪️ ' . $r['name'] . " — bo'sh";
        }
    }
    if ($open) {
        $L[] = '';
        $L[] = 'Ochiq xonalardagi hisob: ' . money($sum);
    }
    return implode("\n", $L) . stale_note($snap);
}

function cmd_stock($snap)
{
    $items = isset($snap['stock']) ? $snap['stock'] : array();
    if (!$items) {
        return "Qoldig'i kuzatiladigan mahsulot yo'q." . stale_note($snap);
    }
    $L = array("🍺 Bar qoldig'i (" . count($items) . ' ta mahsulot):', '');
    foreach ($items as $p) {
        $L[] = (!empty($p['low']) ? '⚠️ ' : '• ') . $p['name'] . ' — ' . $p['stock'] . ' dona';
    }
    return implode("\n", $L) . stale_note($snap);
}

/** Jadval javobini kutish chegarasi, soniya (veb-ilova 13–30 soniyada javob beradi) */
const SHEET_TIMEOUT = 60;

/**
 * Google jadvalidan bir kunlik ko'rsatkichlar (sheets/hisobot.gs veb-ilovasi).
 * Natija: array('naqd' => ..., 'click' => ..., 'terminal' => ..., 'massaj' => ...) yoki null (sozlanmagan / javob yo'q).
 */
function sheet_day($date, $tick = null)
{
    $c = cfg();
    $url = isset($c['sheet_url']) ? trim((string) $c['sheet_url']) : '';
    if ($url === '') {
        return null;
    }
    $url .= (strpos($url, '?') === false ? '?' : '&')
        . http_build_query(array('key' => isset($c['sheet_key']) ? (string) $c['sheet_key'] : '', 'date' => $date), '', '&');
    $res = http_get($url, SHEET_TIMEOUT, $tick);
    $j = is_string($res) ? json_decode($res, true) : null;
    if (!is_array($j) || empty($j['ok']) || !isset($j['naqd'], $j['click'], $j['terminal'], $j['massaj'])) {
        return null;
    }
    return $j;
}

/**
 * Oddiy GET (Apps Script boshqa manzilga yo'naltiradi — yo'naltirishga ergashiladi).
 * $tick berilsa, javob kutilayotganda har TICK_SECONDS da chaqiriladi: $tick(1), $tick(2), ... (faqat curl bor bo'lsa).
 */
function http_get($url, $timeout = 20, $tick = null)
{
    if (isset($GLOBALS['HTTP_STUB']) && is_callable($GLOBALS['HTTP_STUB'])) {
        return call_user_func($GLOBALS['HTTP_STUB'], $url, $tick);
    }
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, array(
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 5,
            CURLOPT_TIMEOUT => $timeout,
        ));
        if ($tick !== null && function_exists('curl_multi_init')) {
            return curl_wait($ch, $tick);
        }
        $res = curl_exec($ch);
        curl_close($ch);
        return $res === false ? null : $res;
    }
    $ctx = stream_context_create(array('http' => array('timeout' => $timeout)));
    $res = @file_get_contents($url, false, $ctx);
    return $res === false ? null : $res;
}

const TICK_SECONDS = 1.5;

/** So'rovni bajarib, kutish davomida $tick ni chaqirib turish */
function curl_wait($ch, $tick)
{
    $mh = curl_multi_init();
    curl_multi_add_handle($mh, $ch);
    $step = 0;
    $next = microtime(true) + TICK_SECONDS;
    $ok = false;
    do {
        $status = curl_multi_exec($mh, $running);
        if ($running) {
            if (curl_multi_select($mh, 0.2) === -1) {
                usleep(100000);
            }
            if (microtime(true) >= $next) {
                call_user_func($tick, ++$step);
                $next = microtime(true) + TICK_SECONDS;
            }
        }
    } while ($running && $status === CURLM_OK);
    while ($info = curl_multi_info_read($mh)) {
        $ok = $info['result'] === CURLE_OK;
    }
    $res = $ok ? curl_multi_getcontent($ch) : null;
    curl_multi_remove_handle($mh, $ch);
    curl_multi_close($mh);
    curl_close($ch);
    return $res;
}

/** "Bugun" kutish xabarining $step-kadri: delfin to'lqinlar orasidan suzib boradi */
function loading_text($step)
{
    $stages = array(
        '💵 Naqd pullar sanalmoqda…',
        '💳 Click to\'lovlari tekshirilmoqda…',
        '🏧 Terminal cheklari yig\'ilmoqda…',
        '💆 Massaj jurnali varaqlanmoqda…',
        '🧮 Hammasi qo\'shib chiqilmoqda…',
        '✨ Hisobotga oxirgi bezak berilmoqda…',
    );
    $width = 8;
    $pos = $step % $width; // uzoq kutilsa delfin boshidan suzadi — xabar qotib qolgandek ko'rinmaydi
    return "📊 Ma'lumotlar yig'ilmoqda\n\n"
        . str_repeat('▫️', $pos) . '🐬' . str_repeat('🌊', $width - 1 - $pos) . "\n\n"
        . $stages[intdiv($step, 2) % count($stages)];
}

/**
 * "Bugun" javobi: jadval so'ralayotganda jonli kutish xabari ko'rsatiladi, keyin tugmali hisobot yuboriladi
 * ($asText — tugmasiz oddiy matn).
 */
function send_today($chat, $snap, $shiftId = null, $asText = false)
{
    // Jadval sekin javob berganda hosting skriptni yarim yo'lda to'xtatib qo'ymasin
    ignore_user_abort(true);
    if (function_exists('set_time_limit')) {
        @set_time_limit(SHEET_TIMEOUT + 30);
    }
    $wait = null;
    if (trim((string) g(cfg(), 'sheet_url', '')) !== '') {
        $r = tg('sendMessage', array('chat_id' => $chat, 'text' => loading_text(0)), 5);
        $wait = isset($r['result']['message_id']) ? $r['result']['message_id'] : null;
    }
    $tick = $wait === null ? null : function ($step) use ($chat, $wait) {
        tg('editMessageText', array('chat_id' => $chat, 'message_id' => $wait, 'text' => loading_text($step)), 5);
    };
    try {
        $rep = today_report($snap, $shiftId);
        $row = $rep['row'];
        $view = array(
            'date' => $rep['date'],
            'shift' => $row === null ? null : (int) $row['shift']['id'],
            'sheet' => sheet_day($rep['date'], $tick),
        );
        if ($asText) {
            send($chat, report_text(build_report($snap, $view)), main_keyboard());
        } else {
            send_report($chat, $snap, $view);
        }
    } finally {
        if ($wait !== null) {
            tg('deleteMessage', array('chat_id' => $chat, 'message_id' => $wait), 5);
        }
    }
}

const FIELDS = array('i' => array('👤 Ilhom', 'ilhom'), 'u' => array('🧹 Uborka', 'uborka'), 'p' => array('🧺 Prachka', 'prachka'));

function button($text, $data, $style = null)
{
    $b = array('text' => $text, 'callback_data' => $data);
    if ($style !== null) {
        $b['style'] = $style;
    }
    return $b;
}

/**
 * Hisobot xabarining hozirgi oynasi: asosiy (jadval + tugmalar) yoki raqam klaviaturasi ($view['pad']).
 * Natija: title, note, table (qatorlar yoki null), big (terilayotgan summa yoki null), buttons (qatorlar).
 */
function screen($report, $view)
{
    $date = date('d.m.Y', strtotime($report['date']));
    $show = function ($v) {
        return $v === null ? '-' : money($v);
    };
    if (!empty($view['pad'])) {
        $pad = $view['pad'];
        $expense = $pad['f'] === 'x';
        $buttons = array();
        foreach (array(array('1', '2', '3'), array('4', '5', '6'), array('7', '8', '9'), array('000', '0', '⌫')) as $keys) {
            $row = array();
            foreach ($keys as $k) {
                $row[] = button($k, $k === '⌫' ? 'x' : 'd:' . $k);
            }
            $buttons[] = $row;
        }
        $last = array(button('✅ Saqlash', 'ok', 'success'));
        if (!$expense) {
            array_unshift($last, button('❌ Berilmadi', 'no', 'danger'));
        } elseif ($pad['id'] !== null) {
            array_unshift($last, button('🗑 O\'chirish', 'no', 'danger'));
        }
        $buttons[] = $last;
        $buttons[] = array(button('⬅️ Orqaga', 'b'));
        if ($expense) {
            $title = ($pad['id'] === null ? '📌 Yangi xarajat' : '📌 Xarajat') . ' · ' . $date;
            $note = 'Nomi: ' . ($pad['n'] !== '' ? $pad['n'] : '—') . '. Nomi va summani chatga yozsa ham bo\'ladi, masalan: Gaz 50000';
        } else {
            $field = FIELDS[$pad['f']];
            $title = $field[0] . ' · ' . $date;
            $note = 'Hozir: ' . $show($report['values'][$field[1]]);
        }
        return array(
            'title' => $title,
            'note' => $note,
            'table' => null,
            'big' => '✍️ ' . money((int) $pad['v']),
            'buttons' => $buttons,
        );
    }
    $edit = array();
    foreach (FIELDS as $f => $field) {
        $edit[] = button('✏️ ' . substr($field[0], strpos($field[0], ' ') + 1), 'e:' . $f);
    }
    $buttons = array($edit);
    $chips = array();
    foreach ($report['expenses'] as $x) {
        $chips[] = button('✏️ ' . $x['n'] . ' · ' . money($x['v']), 'xe:' . $x['id']);
    }
    $buttons = array_merge($buttons, array_chunk($chips, 2));
    if (count($report['expenses']) < MAX_EXPENSES) {
        $buttons[] = array(button('➕ Xarajat', 'xn', 'success'));
    }
    $row = $report['row'];
    // Oxirgi smenalar (boshqa kunlarniki ham), yangisi tepada
    if (count($report['recent']) > 1 || ($row === null && $report['recent'])) {
        foreach ($report['recent'] as $r) {
            $on = $row !== null && $r['shift']['id'] === $row['shift']['id'];
            $buttons[] = array(button(
                ($on ? '✅ ' : '') . '№' . $r['shift']['id'] . ' · ' . dm($r['shift']['openedAt']) . ' ' . hm($r['shift']['openedAt'])
                    . ' · ' . money(g(g($r, 'summary', array()), 'total')),
                'k:' . $r['shift']['id'],
                $on ? 'primary' : null
            ));
        }
    }
    return array(
        'title' => '📈 Kunlik hisobot · ' . $date,
        'note' => $row === null ? 'Smena yo\'q' : '🕒 Smena №' . $row['shift']['id'] . ' · ' . shift_hours($row['shift']) . ' · ' . g($row['shift'], 'openedByName', '—'),
        'table' => report_rows($report),
        'big' => null,
        'buttons' => $buttons,
    );
}

/** Rich HTML: sarlavha, jadval va xabar ichidagi tugmalar */
function screen_html($screen)
{
    $e = function ($t) {
        return htmlspecialchars((string) $t, ENT_COMPAT, 'UTF-8');
    };
    $h = '<h4>' . $e($screen['title']) . '</h4><p>' . $e($screen['note']) . '</p>';
    if ($screen['table'] !== null) {
        $h .= '<table bordered striped>';
        foreach ($screen['table'] as $r) {
            $h .= $r[1] === null // bo'lim sarlavhasi
                ? '<tr><th colspan="2">' . $e($r[0]) . '</th></tr>'
                : '<tr><td>' . $e($r[0]) . '</td><td align="right"><b>' . $e($r[1]) . '</b></td></tr>';
        }
        $h .= '</table>';
    }
    if ($screen['big'] !== null) {
        $h .= '<h3>' . $e($screen['big']) . '</h3>';
    }
    foreach ($screen['buttons'] as $row) {
        $h .= '<tg-button-row align="center">';
        foreach ($row as $b) {
            $h .= '<tg-button type="callback_data" data="' . $e($b['callback_data']) . '"'
                . (isset($b['style']) ? ' style="' . $e($b['style']) . '"' : '') . '>' . $e($b['text']) . '</tg-button>';
        }
        $h .= '</tg-button-row>';
    }
    return $h;
}

/** Rich xabar qabul qilinmaganda: o'sha oyna oddiy matn ko'rinishida (tugmalar xabar ostida) */
function screen_plain($screen)
{
    $L = array($screen['title'], $screen['note'], '');
    $L = array_merge($L, row_lines((array) $screen['table']));
    if ($screen['big'] !== null) {
        $L[] = $screen['big'];
    }
    return rtrim(implode("\n", $L));
}

/** sendMessage / editMessageText uchun xabar qismi */
function screen_params($screen, $rich)
{
    if ($rich) {
        return array('rich_message' => array('html' => screen_html($screen)));
    }
    return array('text' => screen_plain($screen), 'reply_markup' => array('inline_keyboard' => $screen['buttons']));
}

/** Tugmali hisobotni yuborish; tugmalar ishlashi uchun xabar ma'lumoti views.json da saqlanadi. Natija: xabar raqami yoki null */
function send_report($chat, $snap, $view)
{
    $screen = screen(build_report($snap, $view), $view);
    $view['rich'] = true;
    $r = tg('sendRichMessage', array('chat_id' => $chat) + screen_params($screen, true));
    if (empty($r['ok'])) {
        $why = is_array($r) ? json_encode($r, JSON_UNESCAPED_UNICODE) : (isset($GLOBALS['TG_LAST_ERR']) ? $GLOBALS['TG_LAST_ERR'] : 'javob yo\'q');
        write_json('rich_error.json', array('at' => time(), 'error' => $why)); // diagnoz.php ko'rsatadi
        $view['rich'] = false;
        $r = tg('sendMessage', array('chat_id' => $chat) + screen_params($screen, false));
    } else {
        @unlink(data_path('rich_error.json'));
    }
    if (empty($r['ok']) || !isset($r['result']['message_id'])) {
        $GLOBALS['TG_SEND_ERR'] = 'hisobot yuborilmadi: ' . json_encode($r, JSON_UNESCAPED_UNICODE);
        return null;
    }
    with_lock('views.lck', function () use ($chat, $r, $view) {
        $views = read_json('views.json', array());
        $views[$chat . ':' . $r['result']['message_id']] = $view;
        write_json('views.json', array_slice($views, -200, null, true));
    });
    return $r['result']['message_id'];
}

/* ───────────── Xarajatlar ───────────── */

const MAX_EXPENSES = 5;

/** Shu kunga qo'shilgan xarajatlar: array(array('id' => ..., 'n' => nomi, 'v' => summa), ...) */
function day_expenses($date)
{
    $all = read_json('expenses.json', array());
    return isset($all[$date]) ? array_values($all[$date]) : array();
}

/**
 * Xarajatni saqlash ($pad: id — o'zgartirilayotgani yoki null, n — nomi, v — summa; $delete — o'chirish).
 * Natija: '' — bo'ldi, aks holda xato matni. views.lck ostida chaqiriladi.
 */
function save_expense($date, $pad, $delete = false)
{
    $all = read_json('expenses.json', array());
    $list = isset($all[$date]) ? array_values($all[$date]) : array();
    $at = null;
    foreach ($list as $i => $x) {
        if ($x['id'] === $pad['id']) {
            $at = $i;
        }
    }
    if ($pad['id'] !== null && $at === null) {
        return 'Bu xarajat allaqachon o\'chirilgan';
    }
    if ($delete) {
        if ($at !== null) {
            array_splice($list, $at, 1);
        }
    } else {
        if ($at === null && count($list) >= MAX_EXPENSES) {
            return 'Bir kunga ' . MAX_EXPENSES . ' tadan ortiq xarajat qo\'shib bo\'lmaydi';
        }
        $item = array(
            'id' => $at === null ? bin2hex(random_bytes(3)) : $pad['id'],
            'n' => $pad['n'] !== '' ? $pad['n'] : 'Xarajat ' . (($at === null ? count($list) : $at) + 1),
            'v' => (int) $pad['v'],
        );
        if ($at === null) {
            $list[] = $item;
        } else {
            $list[$at] = $item;
        }
    }
    $all[$date] = $list;
    return write_json('expenses.json', $all) ? '' : 'Saqlab bo\'lmadi';
}

/** Chatga yozilgan matn: "Gaz 50 000" → array('Gaz', '50000'), "50000" → array('', '50000'), "Gaz" → array('Gaz', '') */
function parse_expense($text)
{
    $t = trim(preg_replace('/\s+/u', ' ', $text));
    $name = $t;
    $sum = '';
    if (preg_match('/^(.*?)(?:^|[\s:=\-—]+)(\d{1,3}(?:[ .,\']\d{3})+|\d+)(?: ?so[\'ʻ‘’]?m)?$/iu', $t, $found)) {
        $name = trim($found[1]);
        $sum = ltrim(preg_replace('/\D/', '', $found[2]), '0');
    }
    preg_match('/^.{0,30}/u', $name, $cut);
    return array(trim($cut[0]), $sum);
}

/** Qaysi chatda xarajat oynasi ochiq (yozilgan matn shu xarajatga tegishli). $messageId null — yopildi */
function expense_waiting($chat, $messageId)
{
    $all = read_json('pending.json', array());
    if ($messageId === null) {
        if (!isset($all[$chat])) {
            return;
        }
        unset($all[$chat]);
    } else {
        $all[$chat] = array('mid' => $messageId, 'at' => time());
    }
    write_json('pending.json', $all);
}

/** Xarajat oynasi ochiqligida chatga yozilgan matn. true — matn ishlatildi */
function handle_expense_text($chat, $text)
{
    $next = with_lock('views.lck', function () use ($chat, $text) {
        $all = read_json('pending.json', array());
        if (!isset($all[$chat]) || time() - (int) $all[$chat]['at'] > 900) {
            return null;
        }
        $key = $chat . ':' . $all[$chat]['mid'];
        $views = read_json('views.json', array());
        $snap = snapshot_or_null();
        if ($snap === null || !isset($views[$key]['pad']['f']) || $views[$key]['pad']['f'] !== 'x') {
            return null;
        }
        $view = $views[$key];
        $pad = $view['pad'];
        list($name, $sum) = parse_expense($text);
        if (strlen($sum) > 9) {
            return array('error' => 'Summa juda katta. Qaytadan yozing.');
        }
        if ($name !== '') {
            $pad['n'] = $name;
        }
        if ($sum !== '') {
            $pad['v'] = $sum;
            $error = save_expense($view['date'], $pad);
            if ($error !== '') {
                return array('error' => $error);
            }
            $pad = null;
        }
        // Eski xabar asosiy ko'rinishga qaytadi, davomi pastdagi yangi xabarda
        $old = array_merge($view, array('pad' => null));
        $views[$key] = $old;
        write_json('views.json', $views);
        tg('editMessageText', array('chat_id' => $chat, 'message_id' => $all[$chat]['mid'])
            + screen_params(screen(build_report($snap, $old), $old), !empty($old['rich'])), 8);
        expense_waiting($chat, null);
        return array('snap' => $snap, 'view' => array_merge($view, array('pad' => $pad)));
    });
    if ($next === null) {
        return false;
    }
    if (isset($next['error'])) {
        send($chat, $next['error']);
        return true;
    }
    $mid = send_report($chat, $next['snap'], $next['view']);
    if ($mid !== null && $next['view']['pad'] !== null) {
        with_lock('views.lck', function () use ($chat, $mid) {
            expense_waiting($chat, $mid);
        });
    }
    return true;
}

/**
 * Hisobot tugmasi bosildi: "k:12" smena, "e:i" summani o'zgartirish (i/u/p), "xn" yangi xarajat, "xe:ID" xarajatni
 * o'zgartirish, "d:7" raqam, "x" o'chirish, "ok" saqlash, "no" berilmadi / xarajatni o'chirish, "b" orqaga.
 */
function handle_callback($q)
{
    if (!isset($q['id'])) {
        return;
    }
    // Boshqa kunning smenasi tanlansa o'sha kunning jadvali so'raladi — qulfdan tashqarida (bir necha soniya oladi)
    $fetched = preload_day($q);
    $answer = with_lock('views.lck', function () use ($q, $fetched) {
        $chat = isset($q['message']['chat']['id']) ? $q['message']['chat']['id'] : null;
        if ($chat === null || !chat_known($chat)) {
            return 'Ruxsat yo\'q';
        }
        $mid = g($q['message'], 'message_id');
        $key = $chat . ':' . $mid;
        $views = read_json('views.json', array());
        $snap = snapshot_or_null();
        if (!isset($views[$key]) || $snap === null) {
            return 'Eski hisobot. «Bugun» ni qayta bosing';
        }
        $view = $views[$key];
        $data = (string) g($q, 'data', '');
        $pad = isset($view['pad']) ? $view['pad'] : null;
        $done = '';
        if (preg_match('/^k:(\d+)$/', $data, $found)) {
            $all = known_shifts($snap);
            $id = (int) $found[1];
            if (!isset($all[$id])) {
                return 'Smena topilmadi';
            }
            $date = shift_date($all[$id]);
            if ($date !== $view['date']) {
                if ($fetched === null || $fetched['date'] !== $date) {
                    return 'Qaytadan bosing';
                }
                $view['date'] = $date;
                $view['sheet'] = $fetched['sheet'];
            }
            $view['shift'] = $id;
            $pad = null;
        } elseif (preg_match('/^e:([iup])$/', $data, $found)) {
            $pad = array('f' => $found[1], 'v' => '');
        } elseif ($data === 'xn') {
            if (count(day_expenses($view['date'])) >= MAX_EXPENSES) {
                return 'Bir kunga ' . MAX_EXPENSES . ' tadan ortiq xarajat qo\'shib bo\'lmaydi';
            }
            $pad = array('f' => 'x', 'v' => '', 'n' => '', 'id' => null);
        } elseif (preg_match('/^xe:([0-9a-f]+)$/', $data, $found)) {
            $pad = null;
            foreach (day_expenses($view['date']) as $x) {
                if ($x['id'] === $found[1]) {
                    $pad = array('f' => 'x', 'v' => (string) $x['v'], 'n' => $x['n'], 'id' => $x['id']);
                }
            }
            if ($pad === null) {
                return 'Bu xarajat allaqachon o\'chirilgan';
            }
        } elseif ($data === 'b') {
            $pad = null;
        } elseif ($pad !== null && preg_match('/^d:(\d|000)$/', $data, $found)) {
            $next = ltrim($pad['v'] . $found[1], '0');
            if (strlen($next) <= 9) {
                $pad['v'] = $next;
            }
        } elseif ($pad !== null && $data === 'x') {
            $pad['v'] = (string) substr($pad['v'], 0, -1);
        } elseif ($pad !== null && ($data === 'ok' || $data === 'no')) {
            if ($data === 'ok' && $pad['v'] === '') {
                return 'Avval summani tering';
            }
            if ($pad['f'] === 'x') {
                $error = save_expense($view['date'], $pad, $data === 'no');
                if ($error !== '') {
                    return $error;
                }
                $done = $data === 'ok' ? 'Saqlandi ✅' : 'O\'chirildi';
            } else {
                $extras = read_json('extras.json', array());
                $extras[$view['date']][$pad['f']] = $data === 'ok' ? (int) $pad['v'] : 0;
                if (!write_json('extras.json', $extras)) {
                    return 'Saqlab bo\'lmadi';
                }
                $done = 'Saqlandi ✅';
            }
            $pad = null;
        } elseif (!in_array($data, array('x', 'ok', 'no'), true) && strpos($data, 'd:') !== 0) {
            return 'Xato so\'rov';
        }
        $view['pad'] = $pad;
        $views[$key] = $view;
        if (!write_json('views.json', $views)) {
            return 'Saqlab bo\'lmadi';
        }
        expense_waiting($chat, $pad !== null && $pad['f'] === 'x' ? $mid : null);
        $r = tg('editMessageText', array('chat_id' => $chat, 'message_id' => $mid)
            + screen_params(screen(build_report($snap, $view), $view), !empty($view['rich'])), 8);
        $same = isset($r['description']) && stripos((string) $r['description'], 'not modified') !== false;
        return (!empty($r['ok']) || $same) ? $done : 'Ekran yangilanmadi, qayta bosing';
    });
    if ($fetched === null) { // aks holda tugmaga allaqachon javob berilgan
        tg('answerCallbackQuery', array('callback_query_id' => $q['id'], 'text' => $answer), 8);
    }
}

/**
 * Boshqa kunga o'tadigan smena tugmasi bo'lsa: tugmaga darhol "yuklanmoqda" deb javob berib, o'sha kunning
 * jadvalini oladi. Natija: array('date' => ..., 'sheet' => ...) yoki null (kerak emas).
 */
function preload_day($q)
{
    $chat = isset($q['message']['chat']['id']) ? $q['message']['chat']['id'] : null;
    if ($chat === null || !chat_known($chat) || !preg_match('/^k:(\d+)$/', (string) g($q, 'data', ''), $found)) {
        return null;
    }
    $views = read_json('views.json', array());
    $snap = snapshot_or_null();
    $key = $chat . ':' . g($q['message'], 'message_id');
    if (!isset($views[$key]) || $snap === null) {
        return null;
    }
    $all = known_shifts($snap);
    $id = (int) $found[1];
    if (!isset($all[$id]) || shift_date($all[$id]) === $views[$key]['date']) {
        return null;
    }
    ignore_user_abort(true);
    if (function_exists('set_time_limit')) {
        @set_time_limit(SHEET_TIMEOUT + 30);
    }
    tg('answerCallbackQuery', array('callback_query_id' => $q['id'], 'text' => '⏳ Jadval yuklanmoqda…'), 8);
    $date = shift_date($all[$id]);
    return array('date' => $date, 'sheet' => sheet_day($date));
}

/** Uborka har ikki kunda: boshlanish sanasidan juft kun o'tgan bo'lsa — shu kun uborka kuni */
function is_cleaning_day($date, $start)
{
    $diff = (new DateTime($start))->diff(new DateTime($date));
    return $diff->days % 2 === 0;
}

/**
 * Smenalarni botning o'zida saqlab borish (dastur faqat oxirgi 6 tasini yuboradi —
 * bir kunda smena ko'p ochilib yopilsa ham yo'qolmasligi uchun).
 */
function remember_shifts($rows)
{
    with_lock('shifts.lck', function () use ($rows) {
        $all = read_json('shifts.json', array());
        foreach ($rows as $r) {
            if (isset($r['shift']['id'], $r['summary']) && is_array($r['summary'])) {
                $all[(int) $r['shift']['id']] = $r;
            }
        }
        ksort($all);
        write_json('shifts.json', array_slice($all, -200, null, true));
    });
}

/** Saqlangan va oxirgi nusxadagi smenalar, id bo'yicha (nusxadagisi yangiroq) */
function known_shifts($snap)
{
    $all = array();
    foreach (array_merge(array_values(read_json('shifts.json', array())), array_values(g($snap, 'shifts', array()))) as $r) {
        if (isset($r['shift']['id'])) {
            $all[(int) $r['shift']['id']] = $r;
        }
    }
    ksort($all);
    return $all;
}

const RECENT_SHIFTS = 5;

/**
 * "Bugun" ostidagi tanlash uchun oxirgi smenalar, yangisi birinchi. Ochib darrov yopilgan (tushumsiz) smenalar
 * o'tkazib yuboriladi; tanlangan smena ro'yxatda doim bo'ladi.
 */
function recent_shifts($snap, $selected = null)
{
    $id = $selected === null ? null : (int) $selected['shift']['id'];
    $list = array_values(array_filter(known_shifts($snap), function ($r) use ($id) {
        return (int) $r['shift']['id'] === $id || !isset($r['shift']['closedAt']) || g(g($r, 'summary', array()), 'total') > 0;
    }));
    $recent = array_slice(array_reverse($list), 0, RECENT_SHIFTS);
    if ($selected !== null && !in_array($id, array_map(function ($r) {
        return (int) $r['shift']['id'];
    }, $recent), true)) {
        array_splice($recent, RECENT_SHIFTS - 1, 1, array($selected));
    }
    return $recent;
}

function shift_date($row)
{
    return date('Y-m-d', intdiv((int) $row['shift']['openedAt'], 1000));
}

/**
 * "Bugun" uchun sana va smena. Smena tanlanmagan bo'lsa — shu sanada ochilganlardan jami summasi eng kattasi.
 * Natija: array('date' => 'Y-m-d', 'shifts' => shu sananing smenalari, 'row' => tanlangan smena yoki null)
 */
function today_report($snap, $shiftId = null)
{
    $all = known_shifts($snap);
    $at = (int) g($snap, 'at', 0);
    $date = date('Y-m-d', $at > 0 ? intdiv($at, 1000) : time());
    $row = ($shiftId !== null && isset($all[$shiftId])) ? $all[$shiftId] : null;
    if ($row !== null) {
        $date = shift_date($row);
    }
    $onDate = function ($d) use ($all) {
        return array_values(array_filter($all, function ($r) use ($d) {
            return shift_date($r) === $d;
        }));
    };
    $list = $onDate($date);
    // Yarim tundan keyin: yangi sanada smena yo'q, kechagi smena hali ochiq — o'sha kun ko'rsatiladi
    if (!$list && isset($snap['shift']['shift']['openedAt'])) {
        $date = shift_date($snap['shift']);
        $list = $onDate($date);
    }
    if ($row === null) {
        foreach ($list as $r) {
            if ($row === null || g(g($r, 'summary', array()), 'total') >= g(g($row, 'summary', array()), 'total')) {
                $row = $r;
            }
        }
    }
    return array('date' => $date, 'shifts' => $list, 'row' => $row);
}

function shift_hours($sh)
{
    $closed = isset($sh['closedAt']) && $sh['closedAt'] !== null;
    return hm($sh['openedAt']) . '–' . ($closed ? hm($sh['closedAt']) : 'hozir');
}

/** Shu kunning Ilhom/uborka/prachka summalari: odatdagisi + tugmalar bilan kiritilgan o'zgarishlar. null — berilmaydi */
function day_extras($date)
{
    $c = cfg();
    $values = array(
        'i' => g($c, 'ilhom', 500000),
        'u' => is_cleaning_day($date, g($c, 'uborka_start', '2026-11-29')) ? g($c, 'uborka', 1500000) : 0,
        'p' => g($c, 'prachka', 200000),
    );
    $all = read_json('extras.json', array());
    if (isset($all[$date])) {
        $values = array_merge($values, $all[$date]);
    }
    return array_map(function ($v) {
        return (int) $v > 0 ? (int) $v : null;
    }, $values);
}

/**
 * Hisobot: $view = array('date' => 'Y-m-d', 'shift' => id yoki null, 'sheet' => jadval javobi yoki null).
 * Natija: sana, shu kunning smenalari, tanlangan smena, 7 ta ko'rsatkich, qo'shilgan xarajatlar va hisob:
 * cost — jami xarajat (massaj + Ilhom + uborka + prachka + qo'shilganlar), left — naqd minus xarajat,
 * total — left + click + terminal. null — "-" (jadval javob bermagan).
 */
function build_report($snap, $view)
{
    $date = $view['date'];
    $list = array_values(array_filter(known_shifts($snap), function ($r) use ($date) {
        return shift_date($r) === $date;
    }));
    $row = null;
    foreach ($list as $r) {
        if ((int) $r['shift']['id'] === (int) $view['shift']) {
            $row = $r;
        }
    }
    $m = $row === null ? array() : g(g($row, 'summary', array()), 'byMethod', array());
    $sheet = $view['sheet'];
    $sum = function ($method, $column) use ($m, $sheet) {
        return $sheet === null ? null : (int) (g($m, $method) + $sheet[$column]);
    };
    $x = day_extras($date);
    $values = array(
        'naqd' => $sum('cash', 'naqd'),
        'click' => $sum('card', 'click'),
        'terminal' => $sum('terminal', 'terminal'),
        'massaj' => $sheet === null ? null : (int) $sheet['massaj'],
        'ilhom' => $x['i'],
        'uborka' => $x['u'],
        'prachka' => $x['p'],
    );
    $expenses = day_expenses($date);
    // Tanlangan smenaning ofitsiant va oshxona ulushi (dasturning eski versiyasi yubormaydi — qator ko'rsatilmaydi)
    $s = $row === null ? array() : g($row, 'summary', array());
    $shares = array();
    foreach (array('waiterShare' => '🤵 Ofitsiantlar ulushi', 'kitchenShare' => '🍳 Oshxona ulushi') as $k => $label) {
        if (isset($s[$k])) {
            $shares[] = array('n' => $label, 'v' => (int) $s[$k]);
        }
    }
    $cost = $left = $total = null;
    if ($sheet !== null) {
        $cost = $values['massaj'] + (int) $x['i'] + (int) $x['u'] + (int) $x['p'] + (int) array_sum(array_column($expenses, 'v'))
            + (int) array_sum(array_column($shares, 'v'));
        $left = $values['naqd'] - $cost;
        $total = $left + $values['click'] + $values['terminal'];
    }
    return array(
        'date' => $date,
        'shifts' => $list,
        'row' => $row,
        'recent' => recent_shifts($snap, $row),
        'values' => $values,
        'expenses' => $expenses,
        'shares' => $shares,
        'cost' => $cost,
        'left' => $left,
        'total' => $total,
    );
}

/** Hisobot jadvali: array(nom, qiymat); qiymati null bo'lgan qator — bo'lim sarlavhasi */
function report_rows($report)
{
    $show = function ($v) {
        return $v === null ? '-' : money($v);
    };
    $v = $report['values'];
    $rows = array(
        array('💵 Naqd', $show($v['naqd'])),
        array('💳 Click', $show($v['click'])),
        array('🏧 Terminal', $show($v['terminal'])),
        array('➖ Xarajatlar (naqddan)', null),
        array('💆 Massaj', $show($v['massaj'])),
        array('👤 Ilhom', $show($v['ilhom'])),
        array('🧹 Uborka', $show($v['uborka'])),
        array('🧺 Prachka', $show($v['prachka'])),
    );
    foreach ($report['shares'] as $x) {
        $rows[] = array($x['n'], money($x['v']));
    }
    foreach ($report['expenses'] as $x) {
        $rows[] = array('📌 ' . $x['n'], money($x['v']));
    }
    array_push(
        $rows,
        array('🧾 Xarajatlar jami', $show($report['cost'])),
        array('📊 Yakun', null),
        array('💵 Naqd qoldiq', $show($report['left'])),
        array('💰 Jami', $show($report['total']))
    );
    return $rows;
}

function row_lines($rows)
{
    $L = array();
    foreach ($rows as $r) {
        if ($r[1] === null) {
            $L[] = '';
            $L[] = $r[0];
        } else {
            $L[] = $r[0] . ': ' . $r[1];
        }
    }
    return $L;
}

/** Hisobotning matn ko'rinishi */
function report_text($report)
{
    $row = $report['row'];
    $L = array('📈 Bugun (' . date('d.m.Y', strtotime($report['date'])) . ')');
    if ($row !== null) {
        $L[] = '🕒 Smena №' . $row['shift']['id'] . ' · ' . shift_hours($row['shift']) . ' · ' . g($row['shift'], 'openedByName', '—');
    }
    $L[] = '';
    return implode("\n", array_merge($L, row_lines(report_rows($report))));
}

/** "Bugun" matni: tanlangan smena + shu kunning Google jadvali + kunlik summalar */
function cmd_today($snap, $shiftId = null, $tick = null)
{
    $rep = today_report($snap, $shiftId);
    $row = $rep['row'];
    return report_text(build_report($snap, array(
        'date' => $rep['date'],
        'shift' => $row === null ? null : (int) $row['shift']['id'],
        'sheet' => sheet_day($rep['date'], $tick),
    )));
}

/* ───────────── Ulangan chatlar ───────────── */

function chat_list()
{
    return read_json('chats.json', array());
}

function chat_known($id)
{
    foreach (chat_list() as $c) {
        if ((string) $c['id'] === (string) $id) {
            return true;
        }
    }
    return false;
}

function chat_add($id, $name)
{
    $list = chat_list();
    foreach ($list as $c) {
        if ((string) $c['id'] === (string) $id) {
            return;
        }
    }
    $list[] = array('id' => $id, 'name' => $name, 'since' => time());
    write_json('chats.json', $list);
}

function chat_remove($id)
{
    $list = array_values(array_filter(chat_list(), function ($c) use ($id) {
        return (string) $c['id'] !== (string) $id;
    }));
    write_json('chats.json', $list);
}

/* ───────────── Buyruqlar ───────────── */

function normalize_command($text)
{
    $t = trim($text);
    $map = array(
        '📊 Joriy smena' => '/hisobot', '🕒 Smenalar' => '/smenalar', '🚪 Xonalar' => '/xonalar',
        '🍺 Ostatka' => '/ostatka', '📈 Bugun' => '/bugun',
    );
    if (isset($map[$t])) {
        return $map[$t];
    }
    // Eski klaviaturadagi smena tugmasi: "✅ Smena №5 · 10:00–18:00 · 450 000"
    if (preg_match('/^\S+ Smena №(\d+) · /u', $t, $found)) {
        return '/bugun ' . $found[1];
    }
    $t = strtolower($t);
    // /buyruq@botnomi → /buyruq
    $t = preg_replace('/^(\/[a-z_]+)@\S+/', '$1', $t);
    return $t;
}

function snapshot_or_null()
{
    $s = read_json('snapshot.json', null);
    return is_array($s) ? $s : null;
}

function reply_for($cmd)
{
    if ($cmd === '/start' || $cmd === '/yordam' || $cmd === '/help') {
        return cmd_help();
    }
    $snap = snapshot_or_null();
    $map = array(
        '/hisobot' => 'cmd_current', '/smena' => 'cmd_current', '/smenalar' => 'cmd_shifts', '/xonalar' => 'cmd_rooms',
        '/ostatka' => 'cmd_stock', '/bugun' => 'cmd_today', '/matn' => 'cmd_today',
    );
    if (!isset($map[$cmd])) {
        return cmd_help();
    }
    if ($snap === null) {
        return no_data_text();
    }
    return call_user_func($map[$cmd], $snap);
}

function handle_message($m)
{
    if (!isset($m['chat']['id'])) {
        return;
    }
    $chat = $m['chat']['id'];
    $text = isset($m['text']) ? trim($m['text']) : '';
    $name = trim((isset($m['from']['first_name']) ? $m['from']['first_name'] : '') . ' ' . (isset($m['from']['last_name']) ? $m['from']['last_name'] : ''));
    $code = (string) (isset(cfg()['pair_code']) ? cfg()['pair_code'] : '');

    if (!chat_known($chat)) {
        if ($code !== '' && ($text === $code || $text === '/start ' . $code)) {
            chat_add($chat, $name);
            send($chat, "✅ Ulandingiz" . ($name !== '' ? ', ' . $name : '') . ".\nEndi smena hisobotlari shu yerga keladi.\n\n" . cmd_help(), main_keyboard());
        } else {
            send($chat, "🔒 Botdan foydalanish uchun ulanish kodini yuboring.\n(Kodni kassa egasidan oling.)");
        }
        return;
    }

    $cmd = normalize_command($text);
    if ($cmd === '/chiqish') {
        chat_remove($chat);
        send($chat, "Siz botdan chiqdingiz. Qayta ulanish uchun kodni yuboring.");
        return;
    }
    if ($text !== '' && substr($cmd, 0, 1) !== '/') {
        if (handle_expense_text($chat, $text)) {
            return;
        }
    } elseif ($cmd !== '') {
        // Boshqa tugma/buyruq bosildi — keyingi matn xarajatga yozilmaydi
        with_lock('views.lck', function () use ($chat) {
            expense_waiting($chat, null);
        });
    }
    if (preg_match('/^\/(bugun|matn)(?: (\d+))?$/', $cmd, $found) && ($snap = snapshot_or_null()) !== null) {
        $id = isset($found[2]) ? (int) $found[2] : null;
        send_today($chat, $snap, $id, $found[1] === 'matn');
        return;
    }
    send($chat, reply_for($cmd), main_keyboard());
}

/** Webhook rejimi yoqilganmi (diagnoz.php?webhook=on yozadi) */
function webhook_enabled()
{
    $m = read_json('mode.json', array());
    return !empty($m['webhook']);
}

function webhook_secret()
{
    return substr(hash('sha256', 'wh|' . (string) (isset(cfg()['secret']) ? cfg()['secret'] : '') . '|' . (string) (isset(cfg()['token']) ? cfg()['token'] : '')), 0, 48);
}

/** Telegramdan so'raladigan yangilik turlari (webhook va getUpdates uchun) */
function update_types()
{
    return array('message', 'callback_query');
}

/** Bitta yangilik: oddiy xabar yoki hisobot tugmasi */
function handle_update($u)
{
    try {
        if (isset($u['message'])) {
            handle_message($u['message']);
        } elseif (isset($u['callback_query'])) {
            handle_callback($u['callback_query']);
        }
    } catch (Throwable $e) {
        $GLOBALS['TG_SEND_ERR'] = 'xabarni ishlashda xato: ' . $e->getMessage();
    }
}

function process_updates()
{
    if (webhook_enabled()) {
        return 0; // webhook rejimida xabarlarni webhook.php oladi
    }
    $st = read_json('offset.json', array('o' => 0));
    $offset = (int) g($st, 'o', 0);
    $res = tg('getUpdates', array('offset' => $offset, 'timeout' => 0, 'allowed_updates' => update_types()));
    if (!$res || empty($res['ok'])) {
        // Webhook o'rnatilgan bo'lsa getUpdates ishlamaydi — olib tashlaymiz
        if (is_array($res) && isset($res['description']) && stripos((string) $res['description'], 'webhook') !== false) {
            tg('deleteWebhook');
        }
        return 0;
    }
    $n = 0;
    foreach ($res['result'] as $u) {
        $offset = max($offset, (int) $u['update_id'] + 1);
        // Avval offset saqlanadi: saqlab bo'lmasa javob BERILMAYDI (aks holda har daqiqa takrorlanardi)
        if (!write_json('offset.json', array('o' => $offset))) {
            return $n;
        }
        if (isset($u['message']) || isset($u['callback_query'])) {
            handle_update($u);
            $n++;
        }
    }
    return $n;
}

/* ───────────── Voqealar navbati (smena ochildi/yopildi) ───────────── */

/** Dasturdan kelgan voqeani navbatga qo'yish (bir xil voqea ikki marta qo'yilmaydi) */
function queue_event($ev)
{
    if (!is_array($ev) || !isset($ev['type']) || !isset($ev['row']['shift']['id'])) {
        return false;
    }
    $id = $ev['type'] . ':' . $ev['row']['shift']['id'];
    if ($ev['type'] === 'shift_closed') {
        $text = shift_closed_text($ev['row']);
    } elseif ($ev['type'] === 'shift_opened') {
        $text = shift_opened_text($ev['row']);
    } else {
        return false;
    }
    return with_lock('outbox.lck', function () use ($id, $text) {
        $box = read_json('outbox.json', array('seen' => array(), 'items' => array()));
        if (in_array($id, $box['seen'], true)) {
            return false;
        }
        $box['seen'][] = $id;
        $box['seen'] = array_slice($box['seen'], -300);
        $box['items'][] = array('id' => $id, 'text' => $text, 'created' => time(), 'sent' => array());
        write_json('outbox.json', $box);
        return true;
    });
}

/** Navbatdagi xabarlarni ulangan chatlarga yuborish. Yuborilmaganlari keyingi safar qayta uriniladi (48 soatgacha). */
function deliver_outbox()
{
    return with_lock('outbox.lck', function () {
        $box = read_json('outbox.json', array('seen' => array(), 'items' => array()));
        $chats = chat_list();
        $left = array();
        $sentCount = 0;
        foreach ($box['items'] as $it) {
            $done = true;
            foreach ($chats as $c) {
                if (in_array($c['id'], $it['sent'], true)) {
                    continue;
                }
                if (send($c['id'], $it['text'])) {
                    $it['sent'][] = $c['id'];
                    $sentCount++;
                } else {
                    $done = false;
                }
            }
            if (!$chats) {
                $done = false;
            }
            if (!$done && (time() - (int) $it['created']) < 48 * 3600) {
                $left[] = $it;
            }
        }
        $box['items'] = $left;
        write_json('outbox.json', $box);
        return $sentCount;
    });
}

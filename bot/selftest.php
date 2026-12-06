<?php
/**
 * Bot mantiqini internet va haqiqiy token SIZ tekshiradi (Telegram so'rovlari soxta funksiya bilan ushlanadi).
 *   php bot/selftest.php
 */
$tmp = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'delfinbot-test-' . getmypid();
@mkdir($tmp, 0775, true);
$GLOBALS['BOT_CONFIG'] = array('token' => 'TEST', 'secret' => 's3cret', 'pair_code' => '4242', 'timezone' => 'Asia/Tashkent', 'data_dir' => $tmp, 'sheet_url' => 'https://example.test/exec');
// Jadval so'rovi soxta: boshida javob yo'q
$GLOBALS['HTTP_STUB'] = function ($url) {
    return null;
};

$sent = array();
$updates = array();
$GLOBALS['TG_STUB'] = function ($method, $params) use (&$sent, &$updates) {
    $GLOBALS['TG_LOG'][] = array($method, $params);
    if ($method === 'sendRichMessage' && !empty($GLOBALS['NO_RICH'])) {
        return array('ok' => false, 'description' => 'Not Found');
    }
    if ($method === 'sendMessage' || $method === 'sendRichMessage') {
        $sent[] = $params;
        return array('ok' => true, 'result' => array('message_id' => count($sent)));
    }
    if ($method === 'getUpdates') {
        $out = array();
        foreach ($updates as $u) {
            if ($u['update_id'] >= $params['offset']) {
                $out[] = $u;
            }
        }
        return array('ok' => true, 'result' => $out);
    }
    return array('ok' => true);
};

require __DIR__ . '/lib.php';

$fails = 0;
function check($cond, $label)
{
    global $fails;
    if (!$cond) {
        $fails++;
    }
    echo ($cond ? 'PASS ' : 'FAIL ') . $label . "\n";
}
function lastText()
{
    global $sent;
    return $sent ? $sent[count($sent) - 1]['text'] : '';
}
function msg($id, $chat, $text)
{
    return array('update_id' => $id, 'message' => array('chat' => array('id' => $chat), 'from' => array('first_name' => 'Ali'), 'text' => $text));
}

$payload = json_decode(file_get_contents(__DIR__ . '/tests/sample-payload.json'), true);
check(is_array($payload) && isset($payload['snapshot']), 'namuna yuklama o\'qildi');

// 1) Begona chat: kod so'raladi, ma'lumot berilmaydi
$updates = array(msg(1, 111, '/hisobot'));
process_updates();
check(strpos(lastText(), 'ulanish kodini') !== false, 'begona chatga kod so\'raladi');
check(count(chat_list()) === 0, 'begona chat ulanmadi');

// 2) Noto'g'ri kod
$updates = array(msg(1, 111, '/hisobot'), msg(2, 111, '9999'));
process_updates();
check(count(chat_list()) === 0, 'noto\'g\'ri kod ulamaydi');

// 3) To'g'ri kod
$updates = array(msg(1, 111, '/hisobot'), msg(2, 111, '9999'), msg(3, 111, '4242'));
process_updates();
check(count(chat_list()) === 1 && strpos(lastText(), 'Ulandingiz') !== false, 'to\'g\'ri kod chatni ulaydi');

// 4) Snapshot kelmagan
$updates = array(msg(4, 111, '📊 Joriy smena'));
process_updates();
check(strpos(lastText(), 'Hali ma\'lumot kelmagan') !== false, 'snapshot yo\'q — tushunarli javob');

// 5) receive.php mantiqi: snapshot + voqealar
$snap = $payload['snapshot'];
$snap['received_at'] = time();
write_json('snapshot.json', $snap);
$q = 0;
foreach ($payload['events'] as $ev) {
    if (queue_event($ev)) {
        $q++;
    }
}
check($q === 1, 'smena yopildi voqeasi navbatga tushdi');
check(queue_event($payload['events'][0]) === false, 'takroriy voqea qabul qilinmaydi');
$before = count($sent);
deliver_outbox();
check(count($sent) === $before + 1, 'xabar ulangan chatga yuborildi');
$closed = lastText();
foreach (array('Smena №1 yopildi', 'Kassir: Ega', 'yopdi: Kassir', 'avtomatik', 'Jami tushum: 140 000', 'Naqd: 50 000', 'Click: 90 000', 'Kassada bo\'lishi kerak naqd: 50 000', 'Topshirilishi kerak: 50 000') as $needle) {
    check(strpos($closed, $needle) !== false, 'yopilish xabarida: ' . $needle);
}
deliver_outbox();
check(count($sent) === $before + 1, 'xabar ikki marta yuborilmadi');

// 6) Buyruqlar
$cases = array(
    '📊 Joriy smena' => array('Joriy smena №2', 'Kassir: Kassir', 'Kassada bo\'lishi kerak naqd'),
    '/smenalar' => array('Oxirgi smenalar', '№2', '№1', 'Topshirilishi kerak'),
    '🚪 Xonalar' => array('1 ta band', 'VIP xona', '3 kishi', '600 000'),
    '/ostatka' => array('Bar qoldig\'i', 'Pista'),
    '/matn' => array('Bugun', 'Naqd: -', 'Click: -', 'Terminal: -', 'Massaj: -', 'Ilhom: 500 000', 'Prachka: 200 000'),
    '/yordam' => array('Joriy smena', 'Ostatka'),
    '/hisobot@delfin_bot' => array('Joriy smena №2'),
);
$id = 10;
foreach ($cases as $text => $needles) {
    $updates = array(msg($id++, 111, $text));
    process_updates();
    foreach ($needles as $n) {
        check(strpos(lastText(), $n) !== false, "'$text' javobida: $n");
    }
}

// 7) Eskirgan snapshot ogohlantirishi
$snap['received_at'] = time() - 3600;
write_json('snapshot.json', $snap);
$updates = array(msg($id++, 111, '/xonalar'));
process_updates();
check(strpos(lastText(), 'daqiqa oldingi') !== false, 'eski ma\'lumot ogohlantiriladi');

// 7b) Kunlik hisobot: jadval javobi soxta
$GLOBALS['HTTP_STUB'] = function ($url) {
    return json_encode(array('ok' => true, 'naqd' => 3900000, 'click' => 700000, 'terminal' => 0, 'massaj' => 125000));
};
// Ikkala smena 29.11 da: №1 (jami 140 000), №2 (jami 0)
$day = strtotime('2026-11-29 10:00:00') * 1000;
$snap['at'] = $day + 7200000;
$snap['shifts'][0]['shift']['openedAt'] = $day + 3600000;
$snap['shifts'][1]['shift']['openedAt'] = $day;
$snap['shifts'][1]['shift']['closedAt'] = $day + 3600000;
$snap['shift'] = $snap['shifts'][0];
write_json('snapshot.json', $snap);
/** Xabardagi jadval: nom => qiymat */
function cells($params)
{
    preg_match_all('/<tr><td>(.*?)<\/td><td align="right"><b>(.*?)<\/b>/u', $params['rich_message']['html'], $m);
    return $m[1] ? array_combine($m[1], $m[2]) : array();
}
function tap($data, $messageId, $chat = 111)
{
    $GLOBALS['TG_LOG'] = array();
    handle_update(array('callback_query' => array('id' => 'q1', 'data' => $data, 'message' => array('chat' => array('id' => $chat), 'message_id' => $messageId))));
    $out = array('answer' => null, 'edit' => null);
    foreach ($GLOBALS['TG_LOG'] as $x) {
        if ($x[0] === 'answerCallbackQuery') {
            $out['answer'] = $x[1]['text'];
        }
        if ($x[0] === 'editMessageText') {
            $out['edit'] = $x[1];
        }
    }
    return $out;
}
function typeSum($field, $keys, $mid)
{
    tap('e:' . $field, $mid);
    foreach ($keys as $k) {
        tap($k, $mid);
    }
    return tap('ok', $mid);
}

// Matn ko'rinishi
$updates = array(msg($id++, 111, '/matn'));
process_updates();
foreach (array('29.11.2026', 'Smena №1', 'Naqd: 3 950 000', 'Click: 790 000', 'Terminal: 0', 'Massaj: 125 000', 'Uborka: 1 500 000') as $needle) {
    check(strpos(lastText(), $needle) !== false, 'eng katta smena hisobotida: ' . $needle);
}
// Rich hisobot
$updates = array(msg($id++, 111, '📈 Bugun'));
process_updates();
$w = $sent[count($sent) - 1];
$mid = count($sent);
$html = $w['rich_message']['html'];
check(!isset($w['reply_markup']) && strpos($html, '<table bordered striped>') !== false, 'rich xabar (tahrirlash mumkin bo\'lishi uchun reply klaviaturasiz)');
// Xarajat: 125 000 + 500 000 + 1 500 000 + 200 000 = 2 325 000; naqd qoldiq 3 950 000 − 2 325 000; jami + 790 000
check(array_values(cells($w)) === array('3 950 000', '790 000', '0', '125 000', '500 000', '1 500 000', '200 000', '2 325 000', '1 625 000', '2 415 000'), 'rich xabar raqamlari');
check(strpos($html, '<th colspan="2">') !== false && strpos($html, 'data="xn"') !== false, 'xarajatlar bo\'limi va tugmasi');
check(substr_count($html, 'data="k:') === 2 && substr_count($html, 'data="e:') === 3, 'smena va o\'zgartirish tugmalari');
$r = tap('k:2', $mid);
check(cells($r['edit'])['💵 Naqd'] === '3 900 000' && strpos($r['edit']['rich_message']['html'], '✅ №2') !== false, 'smena almashtirildi');
$r = tap('e:i', $mid);
check(substr_count($r['edit']['rich_message']['html'], 'data="d:') === 11, 'raqam klaviaturasi');
$r = tap('ok', $mid);
check($r['answer'] === 'Avval summani tering' && $r['edit'] === null, 'bo\'sh summa saqlanmaydi');
tap('d:0', $mid);
tap('d:6', $mid);
tap('d:000', $mid);
tap('d:0', $mid);
tap('d:0', $mid);
tap('d:5', $mid);
$r = tap('x', $mid);
check(strpos($r['edit']['rich_message']['html'], '✍️ 600 000') !== false, 'terilgan summa');
$r = tap('ok', $mid);
check($r['answer'] === 'Saqlandi ✅' && cells($r['edit'])['👤 Ilhom'] === '600 000' && cells($r['edit'])['💵 Naqd'] === '3 900 000', 'Ilhom saqlandi, smena o\'zgarmadi');
tap('e:u', $mid);
$r = tap('no', $mid);
check(cells($r['edit'])['🧹 Uborka'] === '-', 'uborka berilmadi');
$r = typeSum('p', array('d:2', 'd:5', 'd:0', 'd:000'), $mid);
check(cells($r['edit'])['🧺 Prachka'] === '250 000', 'prachka o\'zgardi');
tap('e:i', $mid);
tap('d:1', $mid);
$r = tap('b', $mid);
check(cells($r['edit'])['👤 Ilhom'] === '600 000', 'orqaga — saqlanmaydi');
$r = tap('d:1', $mid);
check($r['edit'] !== null && cells($r['edit'])['👤 Ilhom'] === '600 000', 'klaviatura yopilgach raqam e\'tiborsiz');
$text = cmd_today($snap);
check(strpos($text, 'Ilhom: 600 000') !== false && strpos($text, 'Uborka: -') !== false && strpos($text, 'Prachka: 250 000') !== false, 'o\'zgarish matnda ham');
check(day_extras('2026-12-01') === array('i' => 500000, 'u' => 1500000, 'p' => 200000), 'boshqa kunda odatdagi summalar');
check(tap('zzz', $mid)['answer'] === 'Xato so\'rov', 'noto\'g\'ri so\'rov rad etildi');
check(tap('k:999', $mid)['answer'] === 'Smena topilmadi', 'yo\'q smena rad etildi');
check(strpos(tap('e:i', 999999)['answer'], 'Eski hisobot') === 0, 'noma\'lum xabar');
$r = tap('e:i', $mid, 555);
check($r['answer'] === 'Ruxsat yo\'q' && $r['edit'] === null, 'begona chat o\'zgartira olmaydi');
// Xarajatlar. Hozir: massaj 125 000, Ilhom 600 000, uborka yo'q, prachka 250 000; №2 naqd 3 900 000, Click 700 000
check(parse_expense('Gaz 50 000') === array('Gaz', '50000') && parse_expense('50000') === array('', '50000')
    && parse_expense('Gaz') === array('Gaz', '') && parse_expense('Taksi 2 kishi: 30.000 so\'m') === array('Taksi 2 kishi', '30000')
    && parse_expense('Qavat 2 30000') === array('Qavat 2', '30000'), 'matndan nom va summa');
function say($text, $chat = 111)
{
    global $updates, $id;
    $updates = array(msg($id++, $chat, $text));
    process_updates();
}
function lastView()
{
    global $sent;
    return array(count($sent), $sent[count($sent) - 1]);
}
// Tugmalarda summa terib
tap('xn', $mid);
tap('d:5', $mid);
tap('d:000', $mid);
$r = tap('ok', $mid);
check($r['answer'] === 'Saqlandi ✅' && cells($r['edit'])['📌 Xarajat 1'] === '5 000', 'tugmalar bilan xarajat');
// Chatga nomi va summasi bilan
tap('xn', $mid);
say('Gaz 50 000');
list($mid2, $msg2) = lastView();
check(cells($msg2)['📌 Gaz'] === '50 000', 'chatdan xarajat — yangi hisobot yuborildi');
check(cells($msg2)['🧾 Xarajatlar jami'] === '1 030 000' && cells($msg2)['💵 Naqd qoldiq'] === '2 870 000' && cells($msg2)['💰 Jami'] === '3 570 000', 'xarajat naqddan ayrildi, jami');
$before = count($sent);
say('Svet 10000');
check(count(day_expenses('2026-11-29')) === 2 && strpos($sent[count($sent) - 1]['text'], 'Tugmalar') !== false, 'oyna yopiq bo\'lsa matn xarajat bo\'lmaydi');
// Avval nomi, keyin summasi
tap('xn', $mid2);
say('Suv');
list($mid3, $msg3) = lastView();
check(strpos($msg3['rich_message']['html'], 'Nomi: Suv') !== false && count(day_expenses('2026-11-29')) === 2, 'faqat nom — summa kutiladi');
say('7000');
list($mid4, $msg4) = lastView();
check(cells($msg4)['📌 Suv'] === '7 000', 'keyin summa — saqlandi');
// 5 tagacha
foreach (array('To\'rt 1', 'Besh 1') as $t) {
    tap('xn', $mid4);
    say($t);
    list($mid4, $msg4) = lastView();
}
check(count(day_expenses('2026-11-29')) === 5 && strpos($msg4['rich_message']['html'], 'data="xn"') === false, '5 ta — qo\'shish tugmasi yo\'qoladi');
check(strpos(tap('xn', $mid4)['answer'], '5 tadan ortiq') !== false, '6-chisi rad etiladi');
// O'zgartirish va o'chirish
$ids = array_column(day_expenses('2026-11-29'), 'id');
tap('xe:' . $ids[1], $mid4);
foreach (array('x', 'x', 'x', 'x', 'x', 'd:8', 'd:000') as $k) {
    tap($k, $mid4);
}
$r = tap('ok', $mid4);
check(cells($r['edit'])['📌 Gaz'] === '8 000' && count(day_expenses('2026-11-29')) === 5, 'xarajat o\'zgartirildi');
tap('xe:' . $ids[0], $mid4);
$r = tap('no', $mid4);
check($r['answer'] === 'O\'chirildi' && !isset(cells($r['edit'])['📌 Xarajat 1']) && count(day_expenses('2026-11-29')) === 4, 'xarajat o\'chirildi');
check(strpos(tap('xe:' . $ids[0], $mid4)['answer'], 'o\'chirilgan') !== false, 'o\'chirilgan xarajat');
// Tugma bosilsa matn kutish bekor bo'ladi
tap('xn', $mid4);
say('📊 Joriy smena');
say('Gaz 1000');
check(count(day_expenses('2026-11-29')) === 4, 'boshqa tugmadan keyin matn yozilmaydi');
check(day_expenses('2026-12-01') === array(), 'xarajat faqat shu kunga');
check(strpos(cmd_today($snap), '📌 Suv: 7 000') !== false && strpos(cmd_today($snap), '💰 Jami: ') !== false, 'matn ko\'rinishida xarajat va jami');
$none = build_report($snap, array('date' => '2026-11-29', 'shift' => 1, 'sheet' => null));
check($none['cost'] === null && $none['total'] === null, 'jadval javobsiz — jami "-"');
@unlink(data_path('expenses.json'));
// Ofitsiant va oshxona ulushi smena xulosasidan
$old = build_report($snap, array('date' => '2026-11-29', 'shift' => 2, 'sheet' => array('naqd' => 0, 'click' => 0, 'terminal' => 0, 'massaj' => 0)));
$with = $snap;
foreach ($with['shifts'] as $i => $sh) {
    if ($sh['shift']['id'] === 2) {
        $with['shifts'][$i]['summary']['waiterShare'] = 15000;
        $with['shifts'][$i]['summary']['kitchenShare'] = 40000;
    }
}
$new = build_report($with, array('date' => '2026-11-29', 'shift' => 2, 'sheet' => array('naqd' => 0, 'click' => 0, 'terminal' => 0, 'massaj' => 0)));
check($old['shares'] === array() && $new['cost'] === $old['cost'] + 55000 && $new['left'] === $old['left'] - 55000, 'ulushlar naqddan ayriladi');
check(strpos(report_text($new), '🤵 Ofitsiantlar ulushi: 15 000') !== false && strpos(report_text($new), '🍳 Oshxona ulushi: 40 000') !== false, 'ulushlar alohida qator');
// Rich qabul qilinmasa — oddiy matn, tugmalar xabar ostida
$GLOBALS['NO_RICH'] = true;
$updates = array(msg($id++, 111, '📈 Bugun'));
process_updates();
$w = $sent[count($sent) - 1];
check(strpos($w['text'], 'Naqd:') !== false && count($w['reply_markup']['inline_keyboard']) > 1, 'rich ketmasa matn + tugmalar');
check(read_json('rich_error.json', null) !== null, 'rich xatosi yozib qo\'yildi');
$r = tap('e:i', count($sent));
check(isset($r['edit']['text'], $r['edit']['reply_markup']['inline_keyboard']) && !isset($r['edit']['rich_message']), 'oddiy ko\'rinishda tahrirlash');
$GLOBALS['NO_RICH'] = false;
// Oxirgi 5 smena: boshqa kunlarniki ham tanlanadi
$many = $snap;
$many['shifts'] = array();
for ($i = 1; $i <= 7; $i++) {
    $x = $snap['shifts'][0];
    $x['shift']['id'] = 100 + $i;
    $x['shift']['openedAt'] = $day - (8 - $i) * 86400000;
    $x['shift']['closedAt'] = $x['shift']['openedAt'] + 3600000;
    $x['summary']['total'] = $i === 6 ? 0 : 1000 * $i; // №106 — ochib darrov yopilgan
    $many['shifts'][] = $x;
}
$ids = array_map(function ($r) {
    return $r['shift']['id'];
}, recent_shifts($many));
check(!in_array(106, $ids, true) && count($ids) === 5 && $ids === array_values(array_filter($ids)) && $ids[0] > $ids[4], 'oxirgi 5 ta, tushumsizi yo\'q, yangisi tepada');
write_json('snapshot.json', $many);
$updates = array(msg($id++, 111, '📈 Bugun'));
process_updates();
$mid5 = count($sent);
$html = $sent[$mid5 - 1]['rich_message']['html'];
check(substr_count($html, 'data="k:') === 5, 'bugun smenasi bo\'lmasa ham 5 ta tugma');
$GLOBALS['HTTP_STUB'] = function ($url) {
    $GLOBALS['ASKED'] = $url;
    return json_encode(array('ok' => true, 'naqd' => 111000, 'click' => 0, 'terminal' => 0, 'massaj' => 0));
};
preg_match('/data="k:(\d+)"/', $html, $first);
$r = tap('k:' . $first[1], $mid5);
$all = known_shifts($many);
$want = shift_date($all[(int) $first[1]]);
check($r['edit'] !== null && strpos($r['edit']['rich_message']['html'], date('d.m.Y', strtotime($want))) !== false && $r['answer'] !== null, 'boshqa kun smenasi ochildi');
$views = read_json('views.json', array());
check($views['111:' . $mid5]['date'] === $want, 'sana saqlandi');
preg_match_all('/data="k:(\d+)"/', $r['edit']['rich_message']['html'], $m);
$other = (int) $m[1][2];
$GLOBALS['ASKED'] = '';
$r = tap('k:' . $other, $mid5);
check(strpos($GLOBALS['ASKED'], 'date=' . shift_date($all[$other])) !== false && strpos($r['answer'], 'yuklanmoqda') !== false, 'o\'sha kunning jadvali so\'raldi');
$GLOBALS['HTTP_STUB'] = function ($url) {
    return json_encode(array('ok' => true, 'naqd' => 3900000, 'click' => 700000, 'terminal' => 0, 'massaj' => 125000));
};
write_json('snapshot.json', $snap);
// Eski klaviaturadagi smena tugmasi
$updates = array(msg($id++, 111, '▫️ Smena №2 · 10:00–11:00 · 0'));
process_updates();
check(strpos($sent[count($sent) - 1]['rich_message']['html'], '✅ №2') !== false, 'eski smena tugmasi ishlaydi');
@unlink(data_path('extras.json'));
// Kutish animatsiyasi: kutish xabari → tahrirlar → hisobot → kutish xabari o'chiriladi
$GLOBALS['HTTP_STUB'] = function ($url, $tick = null) {
    for ($i = 1; $tick !== null && $i <= 12; $i++) {
        $tick($i);
    }
    return json_encode(array('ok' => true, 'naqd' => 0, 'click' => 0, 'terminal' => 0, 'massaj' => 0));
};
$GLOBALS['TG_LOG'] = array();
$updates = array(msg($id++, 111, '📈 Bugun'));
process_updates();
$log = array_values(array_filter($GLOBALS['TG_LOG'], function ($x) {
    return $x[0] !== 'getUpdates';
}));
$methods = array_column($log, 0);
check($methods[0] === 'sendMessage' && strpos($log[0][1]['text'], 'yig\'ilmoqda') !== false, 'avval kutish xabari');
check(count(array_keys($methods, 'editMessageText')) === 12, 'animatsiya kadrlari');
$frames = true;
for ($i = 1; $i <= 40; $i++) {
    $frames = $frames && loading_text($i) !== loading_text($i - 1);
}
check($frames, 'ketma-ket kadrlar har doim farqli');
check($methods[count($methods) - 2] === 'sendRichMessage', 'keyin hisobot');
check($methods[count($methods) - 1] === 'deleteMessage' && $log[count($log) - 1][1]['message_id'] === count($sent) - 1, 'kutish xabari o\'chirildi');
$GLOBALS['HTTP_STUB'] = function ($url) {
    return json_encode(array('ok' => true, 'naqd' => 3900000, 'click' => 700000, 'terminal' => 0, 'massaj' => 125000));
};

// Dastur ro'yxatidan chiqib ketgan smena botda saqlanib qoladi
remember_shifts($snap['shifts']);
$later = $snap;
$later['shifts'] = array($snap['shifts'][0]);
check(strpos(cmd_today($later), 'Smena №1') !== false, 'eski smena saqlangan');
// Yarim tundan keyin, kechagi smena ochiq
$later['at'] = $day + 86400000;
check(strpos(cmd_today($later), '29.11.2026') !== false, 'ochiq smena kuni ko\'rsatiladi');
// Uborka kuni emas
$later['at'] = $day + 86400000;
$later['shift'] = null;
check(strpos(cmd_today($later), 'Uborka: -') !== false, 'uborka kuni emas — "-"');

// 8) Ikkinchi odam ulanadi va keyingi xabarni oladi; chiqish
$updates = array(msg($id++, 222, '/start 4242'));
process_updates();
check(count(chat_list()) === 2, 'ikkinchi chat ulandi (/start kod)');
$ev2 = array('type' => 'shift_opened', 'at' => 1, 'row' => $payload['snapshot']['shift']);
queue_event($ev2);
$before = count($sent);
deliver_outbox();
check(count($sent) === $before + 2, 'smena ochildi xabari ikkala chatga');
$updates = array(msg($id++, 222, '/chiqish'));
process_updates();
check(count(chat_list()) === 1, 'chiqish chatni o\'chiradi');

// 9) Uzun xabar bo'linadi
$long = '';
for ($i = 0; $i < 400; $i++) {
    $long .= "Qator $i " . str_repeat('x', 20) . "\n";
}
$before = count($sent);
send(111, $long);
check(count($sent) > $before + 1, 'uzun xabar bo\'laklarga bo\'lindi');

// Tozalash
foreach (glob($tmp . '/*') as $f) {
    @unlink($f);
}
@rmdir($tmp);
echo $fails === 0 ? "\nHAMMASI YAXSHI\n" : "\nXATOLAR: $fails\n";
exit($fails === 0 ? 0 : 1);

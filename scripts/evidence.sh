#!/usr/bin/env bash
# Mengumpulkan bukti pengujian ke docs/evidence/<mode>-<waktu>.log (stdout ditampilkan sekaligus).
#
#   ./scripts/evidence.sh api            URL              # request/response tiap endpoint + smoke test
#   ./scripts/evidence.sh persist-write  URL              # buat tiket penanda, simpan ID-nya
#   ./scripts/evidence.sh persist-verify URL              # cek tiket penanda masih ada (setelah restart/ganti EC2)
#   ./scripts/evidence.sh security       URL [DB_HOST]    # port tertutup, RDS privat, injeksi, batas input
#   ./scripts/evidence.sh watch          URL [detik]      # pantau /health tiap detik selama kegagalan & pemulihan
#
# URL contoh: http://3.238.56.183:3000. DB_HOST = endpoint RDS (lihat ~/ticketing.env di CloudShell).
set -uo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:?mode: api | persist-write | persist-verify | security | watch}"
URL="${2:?URL aplikasi, mis. http://1.2.3.4:3000}"
URL="${URL%/}"
OUT_DIR="$ROOT_DIR/docs/evidence"; mkdir -p "$OUT_DIR"
LOG="$OUT_DIR/$MODE-$(date +%Y%m%d-%H%M%S).log"
PERSIST_FILE="$OUT_DIR/.persist-id"
HOST="$(sed -E 's#^https?://([^:/]+).*#\1#' <<<"$URL")"
JSON=(-H 'Content-Type: application/json')
PASS=0; FAIL=0

exec > >(tee "$LOG") 2>&1
echo "# Bukti pengujian: $MODE"
echo "# Target : $URL"
echo "# Waktu  : $(date '+%Y-%m-%d %H:%M:%S %Z') ($(date -u '+%H:%M:%S UTC'))"
echo "# Mesin  : $(uname -sm), curl $(curl --version | head -1 | cut -d' ' -f2)"
echo

# req <judul> <curl args...>: tampilkan request dan response lengkap (header + body)
req() {
  local title="$1"; shift
  echo "---- $title"
  echo "\$ curl -sS -i $*"
  BODY="$(curl -sS -i -m 10 "$@")"; echo "$BODY"; echo
  CODE="$(head -1 <<<"$BODY" | awk '{print $2}')"
  BODY="${BODY#*$'\r\n\r\n'}"
}
# expect <kode> <keterangan>
expect() {
  if [[ "$CODE" == "$1" ]]; then echo "  => PASS ($CODE) $2"; PASS=$((PASS+1))
  else echo "  => FAIL (dapat $CODE, harus $1) $2"; FAIL=$((FAIL+1)); fi
  echo
}
check() {  # check <deskripsi> <perintah...>: lulus jika perintah sukses
  local d="$1"; shift
  if "$@"; then echo "  => PASS $d"; PASS=$((PASS+1)); else echo "  => FAIL $d"; FAIL=$((FAIL+1)); fi
}
id_of() { grep -o '"ticketId":"[^"]*"' <<<"$1" | head -1 | cut -d'"' -f4; }
# tcp_open <host> <port>: sukses jika koneksi TCP terbuka dalam 4 detik
tcp_open() { timeout 4 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }
summary() { echo; echo "# Hasil: $PASS lulus, $FAIL gagal"; echo "# Log: ${LOG#"$ROOT_DIR"/}"; [[ $FAIL -eq 0 ]]; }

case "$MODE" in
api)
  req 'Health check' "$URL/health";                                                     expect 200 'database terhubung'
  req 'Buat tiket' -X POST "${JSON[@]}" "$URL/tickets" \
      -d '{"title":"Wifi lab 3 mati","description":"Sejak 08.00","priority":"high"}';   expect 201 'tiket dibuat, status open'
  ID="$(id_of "$BODY")"
  req 'Baca tiket' "$URL/tickets/$ID";                                                  expect 200 'tiket ditemukan'
  req 'Daftar tiket' "$URL/tickets?status=open";                                        expect 200 'daftar berstatus open'
  req 'Ubah status' -X PUT "${JSON[@]}" "$URL/tickets/$ID" -d '{"status":"in_progress"}'; expect 200 'status in_progress'
  req 'Tutup tiket' -X PUT "${JSON[@]}" "$URL/tickets/$ID" -d '{"status":"closed"}';    expect 200 'status closed'
  req 'Hapus tiket' -X DELETE "$URL/tickets/$ID";                                       expect 204 'tiket dihapus'
  req 'Baca tiket yang sudah dihapus' "$URL/tickets/$ID";                               expect 404 'tidak ditemukan'
  req 'Validasi: tanpa judul' -X POST "${JSON[@]}" "$URL/tickets" -d '{}';              expect 400 'ditolak'
  req 'Validasi: prioritas salah' -X POST "${JSON[@]}" "$URL/tickets" -d '{"title":"x","priority":"urgent"}'; expect 400 'ditolak'
  req 'Validasi: JSON rusak' -X POST "${JSON[@]}" "$URL/tickets" -d '{"title":';       expect 400 'ditolak'
  req 'Route tidak dikenal' "$URL/tidak-ada";                                           expect 404 'route not found'
  echo "---- Smoke test lengkap (scripts/smoke-test.sh)"
  "$ROOT_DIR/scripts/smoke-test.sh" "$URL" | sed 's/\x1b\[[0-9;]*m//g'
  check 'smoke test 0 gagal' test "${PIPESTATUS[0]}" -eq 0
  summary ;;

persist-write)
  MARK="Uji persistensi $(date '+%Y-%m-%d %H:%M:%S')"
  req 'Buat tiket penanda' -X POST "${JSON[@]}" "$URL/tickets" \
      -d "{\"title\":\"$MARK\",\"description\":\"Harus tetap ada setelah container/EC2 diganti\",\"priority\":\"low\"}"
  expect 201 'tiket penanda dibuat'
  ID="$(id_of "$BODY")"; echo "$ID" > "$PERSIST_FILE"
  echo "ID tiket penanda: $ID (disimpan di ${PERSIST_FILE#"$ROOT_DIR"/})"
  echo
  echo "Langkah berikutnya: restart container / reboot EC2 / terminate EC2 lalu deploy EC2 baru,"
  echo "kemudian jalankan: ./scripts/evidence.sh persist-verify <URL-baru>"
  summary ;;

persist-verify)
  ID="$(cat "$PERSIST_FILE" 2>/dev/null)" || { echo "Jalankan persist-write dulu"; exit 1; }
  req 'Baca tiket penanda setelah gangguan' "$URL/tickets/$ID"
  expect 200 "tiket $ID masih ada (data tersimpan di database, bukan di dalam container)"
  req 'Tiket penanda ada di daftar' "$URL/tickets"
  check 'tiket penanda muncul di GET /tickets' grep -q "$ID" <<<"$BODY"
  summary ;;

security)
  DB_HOST="${3:-}"
  echo "---- 1. Port yang terbuka di EC2 ($HOST): hanya 3000"
  check 'port 3000 (aplikasi) terbuka' tcp_open "$HOST" 3000
  for p in 22 80 443 3306; do
    check "port $p tertutup/difilter dari internet" bash -c "! timeout 4 bash -c 'exec 3<>/dev/tcp/$HOST/$p' 2>/dev/null"
  done
  echo
  if [[ -n "$DB_HOST" ]]; then
    echo "---- 2. RDS tidak bisa diakses dari internet ($DB_HOST)"
    DB_IP="$(getent hosts "$DB_HOST" | awk '{print $1}' | head -1)"
    echo "DNS $DB_HOST -> ${DB_IP:-tidak terresolve}"
    check 'endpoint RDS resolve ke IP privat VPC (172.31.x.x)' grep -q '^172\.31\.' <<<"$DB_IP"
    check 'MySQL 3306 tidak bisa dihubungi dari internet' bash -c "! timeout 4 bash -c 'exec 3<>/dev/tcp/$DB_HOST/3306' 2>/dev/null"
    echo
  else
    echo "---- 2. (dilewati: berikan DB_HOST sebagai argumen ke-3 untuk menguji RDS)"; echo
  fi
  echo "---- 3. SQL injection (query memakai parameter, bukan string)"
  req 'ID berisi payload SQL' "$URL/tickets/'%20OR%20'1'%3D'1";                          expect 404 'diperlakukan sebagai ID biasa'
  req 'Filter status berisi payload SQL' "$URL/tickets?status=open'%20OR%201%3D1--";     expect 400 'ditolak oleh validasi'
  req 'Judul berisi payload SQL' -X POST "${JSON[@]}" "$URL/tickets" \
      -d "{\"title\":\"x'); DROP TABLE tickets; --\"}";                                    expect 201 'disimpan sebagai teks biasa'
  SQLI_ID="$(id_of "$BODY")"
  req 'Tabel tetap utuh setelah payload' "$URL/tickets";                                 expect 200 'tabel tickets masih ada'
  echo "---- 4. XSS disimpan sebagai teks (UI menampilkan lewat textContent)"
  req 'Judul berisi <script>' -X POST "${JSON[@]}" "$URL/tickets" -d '{"title":"<script>alert(1)</script>"}'
  expect 201 'disimpan apa adanya, tidak dieksekusi'
  XSS_ID="$(id_of "$BODY")"
  echo "---- 5. Batas input"
  BIG="$(head -c 20000 /dev/zero | tr '\0' a)"
  echo "---- Body > 16 KB (judul 20.000 karakter)"
  echo "\$ curl -X POST $URL/tickets -d '{\"title\":\"aaaa...(20000)\"}'"
  CODE="$(curl -s -o /dev/null -w '%{http_code}' -m 10 -X POST "${JSON[@]}" "$URL/tickets" -d "{\"title\":\"$BIG\"}")"
  echo "HTTP $CODE"
  expect 413 'payload terlalu besar ditolak'
  echo "---- Judul 300 karakter (batas 255)"
  CODE="$(curl -s -o /dev/null -w '%{http_code}' -m 10 -X POST "${JSON[@]}" "$URL/tickets" -d "{\"title\":\"${BIG:0:300}\"}")"
  echo "HTTP $CODE"; expect 400 'ditolak'
  echo "---- 6. Header tidak membocorkan teknologi server"
  HDR="$(curl -sS -I -m 10 "$URL/health")"; echo "$HDR"
  check 'tidak ada header X-Powered-By' bash -c "! grep -qi '^x-powered-by' <<<\"\$0\"" "$HDR"
  echo
  echo "---- 7. Repo tidak berisi kredensial (git grep: access key, secret key, password berisi nilai)"
  if git -C "$ROOT_DIR" rev-parse HEAD >/dev/null 2>&1; then
    HITS="$(git -C "$ROOT_DIR" grep -nIE "AKIA[0-9A-Z]{16}|aws_secret_access_key|aws_session_token|PASSWORD['\"]?[[:space:]]*[:=][[:space:]]*['\"][^'\"<\$_ ]{6,}" HEAD -- . ':!scripts/evidence.sh' || true)"
    echo "${HITS:-tidak ada temuan}"
    check 'tidak ada access key, secret key, atau password di repo' test -z "$HITS"
  fi
  echo
  for id in $SQLI_ID $XSS_ID; do curl -s -o /dev/null -m 10 -X DELETE "$URL/tickets/$id"; done
  echo "(tiket uji keamanan sudah dihapus lagi)"
  summary ;;

watch)
  SECS="${3:-300}"
  echo "Memantau $URL/health tiap 1 detik selama $SECS detik. Ctrl-C untuk berhenti lebih awal."
  echo "Lakukan gangguan sekarang (reboot EC2, stop container, atau stop RDS), lalu tunggu pulih."
  echo
  printf '%-10s %-6s %-8s %s\n' WAKTU KODE DURASI STATUS
  last=''; down_at=''; end=$((SECONDS + SECS))
  trap 'echo; echo "# dihentikan"; exit 0' INT
  while (( SECONDS < end )); do
    r="$(curl -s -o /dev/null -m 3 -w '%{http_code} %{time_total}' "$URL/health")"
    code="${r%% *}"; t="${r##* }"
    if [[ "$code" == 200 ]]; then st=UP; else st=DOWN; fi
    now="$(date +%H:%M:%S)"
    if [[ "$st" != "$last" ]]; then
      printf '%-10s %-6s %-8s %s\n' "$now" "$code" "${t}s" "$st  <== berubah"
      if [[ "$st" == DOWN ]]; then down_at=$SECONDS
      elif [[ -n "$down_at" ]]; then echo "           pulih setelah $((SECONDS - down_at)) detik"; down_at=''; fi
      last="$st"
    else
      printf '%-10s %-6s %-8s %s\n' "$now" "$code" "${t}s" "$st"
    fi
    sleep 1
  done ;;

*) echo "mode tidak dikenal: $MODE"; exit 2 ;;
esac

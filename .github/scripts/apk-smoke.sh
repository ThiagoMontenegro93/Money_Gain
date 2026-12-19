#!/usr/bin/env bash
# Teste do APK no emulador: instala, abre, espera a tela de entrada e confere que não houve crash.
set -uo pipefail
APK_DIR="${1:-apk}"
PKG=app.lendcontrol.pro
OUT=emulador
mkdir -p "$OUT"
APK=$(ls "$APK_DIR"/*.apk | head -1)
echo "==> instalando $APK"
adb install -r -g "$APK" || { echo "::error::APK não instalou"; exit 1; }
adb logcat -c
echo "==> abrindo o app"
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > /dev/null
found=""
for i in $(seq 1 45); do
  sleep 2
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 && adb pull /sdcard/ui.xml "$OUT/ui.xml" > /dev/null 2>&1
  if grep -qE 'Entrar|Testar e salvar|LendControl' "$OUT/ui.xml" 2>/dev/null; then found=1; break; fi
done
adb exec-out screencap -p > "$OUT/tela-inicial.png"
adb logcat -d > "$OUT/logcat.txt"
if grep -E "FATAL EXCEPTION|AndroidRuntime: Process: $PKG" "$OUT/logcat.txt" | head -5 | grep -q .; then
  grep -A20 "FATAL EXCEPTION" "$OUT/logcat.txt" | head -40
  echo "::error::o app fechou sozinho (crash) ao abrir"; exit 1
fi
if ! adb shell pidof "$PKG" > /dev/null; then echo "::error::o app não está rodando depois de abrir"; exit 1; fi
if [[ -z "$found" ]]; then echo "::error::a tela de entrada não apareceu em 90 s"; exit 1; fi
echo "==> rotação (tela deitada) e volta"
adb shell settings put system accelerometer_rotation 0
adb shell settings put system user_rotation 1; sleep 3
adb exec-out screencap -p > "$OUT/tela-deitada.png"
adb shell settings put system user_rotation 0; sleep 2
adb logcat -d > "$OUT/logcat.txt"
if grep -q "FATAL EXCEPTION" "$OUT/logcat.txt" || ! adb shell pidof "$PKG" > /dev/null; then echo "::error::o app fechou ao girar a tela"; exit 1; fi

# ---------- modo teste no aparelho (sem servidor) ----------
dump() { adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 && adb pull /sdcard/ui.xml "$OUT/ui.xml" > /dev/null 2>&1; }
# toca no centro do primeiro elemento cujo texto contém $1
tap_text() {
  dump
  local b
  b=$(python3 - "$1" "$OUT/ui.xml" <<'PY'
import re, sys
xml = open(sys.argv[2], encoding='utf-8', errors='ignore').read()
for m in re.finditer(r'<node [^>]*>', xml):
    n = m.group(0)
    t = re.search(r' text="([^"]*)"', n); d = re.search(r'content-desc="([^"]*)"', n)
    if sys.argv[1] in ((t.group(1) if t else '') + ' ' + (d.group(1) if d else '')):
        x1, y1, x2, y2 = map(int, re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', n).groups())
        print((x1 + x2) // 2, (y1 + y2) // 2); break
PY
)
  [[ -n "$b" ]] && adb shell input tap $b && return 0
  return 1
}
wait_text() { for i in $(seq 1 "${2:-30}"); do sleep 2; dump; grep -q "$1" "$OUT/ui.xml" 2>/dev/null && return 0; done; return 1; }

echo "==> modo teste: Usar só neste celular"
if ! tap_text "Usar só neste celular"; then adb shell input swipe 500 1500 500 600 300; sleep 1; tap_text "Usar só neste celular" || { echo "::error::botão do modo teste não apareceu"; exit 1; }; fi
wait_text "dados só neste celular" 15 || { echo "::error::aviso do modo teste não apareceu"; exit 1; }
adb exec-out screencap -p > "$OUT/modo-teste-login.png"
adb shell input keyevent 111 # fecha o teclado, se aberto
tap_text "Entrar" || { echo "::error::botão Entrar não encontrado"; exit 1; }
wait_text "Dashboard" 60 && grep -q "Modo teste" "$OUT/ui.xml" || { adb exec-out screencap -p > "$OUT/modo-teste-erro.png"; echo "::error::não entrou no modo teste"; exit 1; }
sleep 3
adb exec-out screencap -p > "$OUT/modo-teste-painel.png"
adb logcat -d > "$OUT/logcat.txt"
if grep -q "FATAL EXCEPTION" "$OUT/logcat.txt" || ! adb shell pidof "$PKG" > /dev/null; then echo "::error::o app fechou no modo teste"; exit 1; fi
echo "APK OK: instalou, abriu, entrou no modo teste (sem servidor) e não fechou sozinho"

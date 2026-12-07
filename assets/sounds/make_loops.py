"""Faz loops sem emenda dos sons ambientes (CC0, Freesound) para o Undertone.

Uso: python -I loops.py <pasta_orig> <pasta_saida>
Para cada <nome>.ogg: decodifica a 48 kHz estéreo, pega um trecho do meio (fora dos fades),
emenda o fim no começo com crossfade de potência igual, iguala o RMS e grava:
  <nome>.opus      o loop (Opus 96 kbps estéreo)
  <nome>-2x.ogg    o loop tocado duas vezes, para ouvir a emenda (Vorbis q6)
"""
import subprocess, sys, os, numpy as np

FF = r'C:\Python314\Lib\site-packages\imageio_ffmpeg\binaries\ffmpeg-win-x86_64-v9.0.2.exe'
SR = 48000
LOOP_S = {'chuva': 75, 'lareira': 75, 'ondas': 90, 'vento': 75, 'riacho': 32, 'floresta': 50}
XFADE_S = 3.0
TARGET_RMS_DB = -26.0   # todos no mesmo nível; o ganho fino fica no código (LOUDNESS_TRIM)
PEAK_MAX_DB = -1.0


def decode(path):
    raw = subprocess.run([FF, '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)


def encode(x, out, args):
    # sem clip: o limitador suave (alimiter) segura os picos dos pingos e estalos
    pcm = x.astype(np.float32).tobytes()
    subprocess.run([FF, '-v', 'error', '-y', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-i', '-',
                    '-af', 'alimiter=limit=0.89:attack=3:release=80:level=disabled', *args, out],
                   input=pcm, check=True)


def rms_db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-12)


def make_loop(x, loop_s):
    n = len(x)
    L = int(loop_s * SR)
    X = int(XFADE_S * SR)
    if L + X > n - 4 * SR:
        L = n - X - 4 * SR
    # trecho mais estável: a janela de L+X com menor variação de nível por segundo
    best, best_var = None, None
    win = SR
    lv = np.array([rms_db(x[i:i + win]) for i in range(0, n - win, win)])
    for s in range(2, len(lv) - (L + X) // win - 2):
        seg = lv[s:s + (L + X) // win]
        v = seg.std() + max(0, seg.max() - np.median(seg) - 6)  # pune picos
        if best_var is None or v < best_var:
            best, best_var = s, v
    start = best * win if best is not None else max(0, (n - (L + X)) // 2)
    if best_var is None:
        best_var = float('nan')
    seg = x[start:start + L + X].copy()
    t = np.linspace(0, np.pi / 2, X)[:, None]
    fade_in, fade_out = np.sin(t), np.cos(t)
    # o fim (L..L+X) entra por baixo do começo (0..X): ao voltar do fim para o começo não há salto
    seg[:X] = seg[:X] * fade_in + seg[L:L + X] * fade_out
    return seg[:L], start / SR, best_var


def main(src, dst):
    os.makedirs(dst, exist_ok=True)
    for name, loop_s in LOOP_S.items():
        p = os.path.join(src, name + '.ogg')
        if not os.path.exists(p):
            print(f'{name}: sem arquivo'); continue
        x = decode(p)
        loop, start, var = make_loop(x, loop_s)
        loop *= 10 ** ((TARGET_RMS_DB - rms_db(loop)) / 20)
        encode(loop, os.path.join(dst, name + '.opus'), ['-c:a', 'libopus', '-b:a', '96k', '-vbr', 'on'])
        encode(np.concatenate([loop, loop]), os.path.join(dst, name + '-2x.ogg'), ['-c:a', 'libvorbis', '-q:a', '6'])
        corr = np.corrcoef(loop[:, 0], loop[:, 1])[0, 1]
        size = os.path.getsize(os.path.join(dst, name + '.opus'))
        y = decode(os.path.join(dst, name + '.opus'))
        print(f'  {name} no opus: rms {rms_db(y):.1f} dB, pico {20*np.log10(np.abs(y).max()):.1f} dB')
        print(f'{name}: original {len(x)/SR:.0f}s, trecho de {start:.0f}s, loop {len(loop)/SR:.0f}s, '
              f'rms {rms_db(loop):.1f} dB, pico {20*np.log10(np.abs(loop).max()):.1f} dB, '
              f'variacao {var:.2f}, corr L/R {corr:.2f}, opus {size/1024:.0f} KB')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])

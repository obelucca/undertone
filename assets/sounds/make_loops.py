"""Faz loops sem emenda dos sons ambientes (CC0, Freesound) para o Undertone.

Uso: python -I make_loops.py <pasta_orig> <pasta_saida>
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


def limit_loop(loop):
    """Limitador suave (alimiter) para os pingos e estalos, SEM quebrar a emenda.

    Dois cuidados (07/12, achado da revisão: o primeiro corte tinha 3 ms de quase silêncio no
    começo, um "tique" a cada volta do loop):
    - latency=1: o alimiter compensa o atraso da antecipação (sem isso a saída sai 144 amostras
      atrasada e o começo fica vazio);
    - o limitador roda sobre [loop, loop, loop] e fica a cópia do meio: o estado dele (ganho em
      recuperação) chega contínuo na emenda, como chegaria tocando em loop.
    """
    L = len(loop)
    pcm = np.concatenate([loop, loop, loop]).astype(np.float32).tobytes()
    raw = subprocess.run([FF, '-v', 'error', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-i', '-',
                          '-af', 'alimiter=limit=0.89:attack=3:release=80:level=disabled:latency=1',
                          '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'],
                         input=pcm, capture_output=True, check=True).stdout
    y = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)
    assert len(y) == 3 * L, (len(y), 3 * L)
    return y[L:2 * L].copy()


def encode(x, out, args):
    pcm = np.clip(x, -1, 1).astype(np.float32).tobytes()
    subprocess.run([FF, '-v', 'error', '-y', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-i', '-', *args, out],
                   input=pcm, check=True)


def seam_report(y):
    """Nível em janelas de 2 ms no começo, no fim e no meio do arquivo DECODIFICADO."""
    w = int(0.002 * SR)
    head, tail = rms_db(y[:w]), rms_db(y[-w:])
    mid = np.median([rms_db(y[i:i + w]) for i in range(w * 10, len(y) - w * 10, len(y) // 200)])
    # salto entre a última e a primeira amostra (como o loop toca), comparado ao passo típico
    jump = np.abs(y[0] - y[-1]).max()
    step = np.median(np.abs(np.diff(y, axis=0)).max(axis=1))
    return head, tail, mid, jump, step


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
        loop = limit_loop(loop)
        encode(loop, os.path.join(dst, name + '.opus'), ['-c:a', 'libopus', '-b:a', '96k', '-vbr', 'on'])
        # a prévia para ouvir sai do PRÓPRIO .opus decodificado, tocado duas vezes: é o que o loop faz
        y = decode(os.path.join(dst, name + '.opus'))
        encode(np.concatenate([y, y]), os.path.join(dst, name + '-2x.ogg'), ['-c:a', 'libvorbis', '-q:a', '6'])
        corr = np.corrcoef(loop[:, 0], loop[:, 1])[0, 1]
        size = os.path.getsize(os.path.join(dst, name + '.opus'))
        head, tail, mid, jump, step = seam_report(y)
        print(f'  {name} no opus: {len(y)} amostras (loop {len(loop)}), rms {rms_db(y):.1f} dB, '
              f'pico {20*np.log10(np.abs(y).max()):.1f} dB | 2 ms: começo {head:.1f}, fim {tail:.1f}, '
              f'mediana {mid:.1f} dB | salto na emenda {jump:.4f} (passo típico {step:.4f})')
        print(f'{name}: original {len(x)/SR:.0f}s, trecho de {start:.0f}s, loop {len(loop)/SR:.0f}s, '
              f'rms {rms_db(loop):.1f} dB, pico {20*np.log10(np.abs(loop).max()):.1f} dB, '
              f'variacao {var:.2f}, corr L/R {corr:.2f}, opus {size/1024:.0f} KB')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])

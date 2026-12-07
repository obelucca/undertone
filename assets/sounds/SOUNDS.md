# Sons de fundo

Gravações de campo reais, todas **CC0 1.0** (domínio público), do Freesound. O CC0 permite
redistribuir, modificar e embutir sem atribuição; os créditos ficam aqui por cortesia e para
documentar a origem.

| Arquivo | Gravação | Autor | Página | Licença |
|---|---|---|---|---|
| `chuva.opus` | steady night rain | chromakei | https://freesound.org/people/chromakei/sounds/547892/ | CC0 1.0 |
| `lareira.opus` | Lit Fireplace | lurpsis | https://freesound.org/people/lurpsis/sounds/444127/ | CC0 1.0 |
| `ondas.opus` | Seawash (calm) | craiggroshek | https://freesound.org/people/craiggroshek/sounds/176617/ | CC0 1.0 |
| `vento.opus` | Dry grass rustling in the wind, in the desert of Chile | felix.blume | https://freesound.org/people/felix.blume/sounds/146436/ | CC0 1.0 |
| `riacho.opus` | Creek 06 (loop) | VKProduktion | https://freesound.org/people/VKProduktion/sounds/231536/ | CC0 1.0 |
| `floresta.opus` | Forest, Winter, Light Wind | Kinoton | https://freesound.org/people/Kinoton/sounds/352436/ | CC0 1.0 |

## Como foram feitos

`make_loops.py` (aprovados de ouvido em 07/12/2026), a partir das previews HQ públicas do
Freesound (`cdn.freesound.org/previews/.../<id>_<user>-hq.ogg`, Vorbis ~192 kbps):

1. decodifica a 48 kHz estéreo;
2. escolhe o trecho mais estável (menor variação de nível por segundo, punindo picos), fora dos
   fades das pontas: 75 s (chuva, lareira, vento), 90 s (ondas), 49 s (floresta), 29 s (riacho);
3. emenda o fim no começo com crossfade de potência igual de 3 s, para o loop não ter costura;
4. iguala todos a **−26 dBFS RMS** (o ganho fino por som fica no código);
5. limitador suave (`alimiter`, teto 0,89, `latency=1`) para os pingos e estalos, rodando sobre o loop
   repetido três vezes e ficando a cópia do meio: o estado do limitador chega contínuo na emenda, como
   chega tocando em loop;
6. Opus 96 kbps VBR estéreo;
7. a prévia de escuta (`<nome>-2x.ogg`, que não entra no pacote) sai do próprio `.opus` decodificado,
   tocado duas vezes, e o script imprime o nível em janelas de 2 ms no começo e no fim do arquivo
   decodificado e o salto na emenda comparado ao passo típico.

**Correção de 07/12/2026.** O primeiro corte tinha ~3 ms de quase silêncio no começo de cada arquivo:
sem `latency=1` o `alimiter` atrasava a saída em 144 amostras, e isso virava um "tique" a cada volta do
loop. Os seis foram refeitos com o passo 5 acima; no `.opus` decodificado, começo e fim ficam em nível
normal (−30 a −21 dB em 2 ms), o salto na emenda é do tamanho de um passo típico e o comprimento é o do loop.

Para refazer: baixe as previews como `<nome>.ogg` numa pasta e rode
`python -I make_loops.py <pasta_orig> <pasta_saida>` (precisa de numpy e do ffmpeg do
`imageio-ffmpeg`; o caminho do ffmpeg está no topo do script).

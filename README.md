# TLM — Jogos

Aplicação multiplayer leve para salas sem cadastro, com:
- **Baralho livre:** mesa compartilhada, mão privada, compra de cartas e descarte na mesa.
- **Truco:** sala para quatro jogadores, mãos privadas, vira, manilhas, pontuação e pedido de truco.

## Requisitos
Node.js 18 ou superior.

## Executar localmente
```bash
npm install
npm start
```
Abra `http://localhost:3000` em cada dispositivo conectado à mesma rede (para testes locais). Para acesso pela internet, publique o projeto em um serviço que aceite Node.js e WebSocket, como Render, Railway ou VPS.

## Observações
- Não há contas. O nome é temporário e a sala usa um código de cinco caracteres.
- O servidor mantém as mãos privadas e envia a cada navegador somente as cartas daquele jogador.
- As salas ficam em memória: reiniciar o servidor encerra as partidas.
- A implementação do Truco usa uma base simplificada de Truco Paulista, com quatro jogadores e pontuação até 12. Antes de usar em torneios, revise as regras de empate, mão de onze, sequência de rodadas e reconexão.
- O baralho livre é uma mesa compartilhada para jogar livremente; não implementa regras de Buraco, Poker, Pife ou outro jogo específico.
- Para produção, recomenda-se adicionar reconexão com recuperação de assento, validação de jogadas, proteção contra abuso e armazenamento temporário de salas.

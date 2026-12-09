# RetroDock XR

**RetroDock XR** é uma estação de console retrô em **Realidade Mista (WebXR / Meta Quest 3)** com controles físicos diegéticos, física de corpo rígido para cartuchos e Memory Cards, tela CRT com shader configurável, emulação real via **Nostalgist.js (RetroArch WASM)**, **PC Link 60fps via WebRTC** e um **aplicativo desktop portátil em Rust (WebView2)** que centraliza ROMs, saves e o servidor HTTPS na rede local.

---

## Cockpit Espacial de 3 Estações

A cena 3D em Realidade Mista (passthrough ou ambiente virtual) é organizada em três módulos independentes e reposicionáveis no espaço:

1. **Mesa Central do Console (Centro)**
   - Console principal com tampa e encaixe magnético de cartuchos, chave **POWER**, botão **EJECT**, chave **PLAY LOCK**, entradas **PORT 1 / PORT 2** e leitor frontal de **Memory Card**.
   - **5 Temas de Hardware Modulares**:
     - `90s SUPER DECK` — clássico 16-bit cinza e roxo.
     - `ATOMIC CYBERPUNK` — policarbonato translúcido com PCB interno iluminado.
     - `16-BIT STEALTH` — acabamento preto brilhante com anel dourado.
     - `HANDHELD DMG` — estética dot-matrix retrô.
     - `PRO STUDIO BRUSHED` — titânio escovado estilo equipamento de estúdio.
   - Tela CRT flutuante com curvatura ajustável, scanlines, máscara de fósforo e alternância de ambiente (*Passthrough MR*, *Dark Retro Void* e *Warm 90s Room*).

2. **Estante de Cartuchos & Memory Cards (Direita)**
   - Grade rolável `3 × 3` para bibliotecas grandes de jogos, além dos cartuchos utilitários (**PC LINK STREAM** e **P2P NETPLAY**).
   - **Baia de Memory Cards Ilimitados**: já vem com 4 cartões (`MAIN SAVE`, `RPG SLOTS`, `ARCADE`, `BACKUP`) e botão **`+ NEW CARD`** para criar novos Memory Cards físicos com cores únicas e contagem de saves no rótulo.
   - Ferramentas físicas integradas na moldura: **`IMPORT ROMS`**, lixeira vermelha **`DELETE ROM`** (com confirmação de 1,5s) e botão **`RECALL CARTRIDGES`** para puxar de volta todos os cartuchos e Memory Cards espalhados pelo ambiente.

3. **Torre A/V & Monitor de Estúdio (Esquerda)**
   - Caixa de som 3D com **woofer animado em tempo real** pela energia dos graves e **medidor VU de LEDs** sincronizado ao `AnalyserNode`.
   - Alternância física entre **Áudio Espacial 3D (`PositionalAudio`)** ancorado na caixa e **Estéreo** padrão.
   - Controles físicos de calibração da tela CRT, scanlines, ambiente e mixer de áudio.

---

## Principais Recursos

### Emulação Retrô & Gerenciamento de ROMs
- **Emulação no navegador/headset** via **Nostalgist.js** (cores RetroArch compilados em WASM).
- **Formatos suportados**:
  | Plataforma | Core | Extensões |
  | :--- | :--- | :--- |
  | Super Nintendo (SNES) | `snes9x` | `.sfc`, `.smc` |
  | Game Boy Advance (GBA) | `mgba` | `.gba` |
  | Game Boy / Color (GB/GBC) | `gambatte` | `.gb`, `.gbc` |
  | Mega Drive / Genesis / Master System | `genesis_plus_gx` | `.md`, `.gen`, `.sms` |
  | Nintendo 8-bit (NES) | `fceumm` | `.nes` |
  | Arquivos compactados | Detecção automática | `.zip` |
- **Capas automáticas**: busca e armazena em cache a arte oficial do jogo via Libretro Thumbnails para estampar no rótulo 3D do cartucho.
- **Saves vinculados ao Memory Card físico**: cada combinação `${romId}_${memoryCardId}` mantém seu próprio Save State/SRAM.

### Física e Áudio Procedural
- **Física rígida (`cannon-es`)**: cartuchos e Memory Cards podem ser agarrados, arremessados e colidem realisticamente com mesa, estante, torre A/V e chão.
- **Áudio baseado em física (WebAudio)**: sintetiza impactos de plástico oco (*clatter*) com intensidade proporcional à velocidade da colisão e um clique mecânico pesado ao encaixar o cartucho no slot magnético.

### PC Link 60fps & Controle Virtual Xbox 360
- **Streaming WebRTC P2P em 60fps** diretamente da tela/janela do PC Windows com áudio estéreo e pareamento rápido por **PIN de 4 dígitos**.
- **Controle virtual Xbox 360 (ViGEmBus)**: os comandos do Meta Quest 3 são encaminhados via WebSocket local (`ws://127.0.0.1:8765`) diretamente para o XInput do Windows.
- **P2P Netplay**: suporte a partidas multiplayer peer-to-peer com avatar espacial.

### Aplicativo Desktop Portátil em Rust (`RetroDock_XR_Portable.exe`)
- **Janela nativa em WebView2** no Windows — sem precisar abrir servidores externos ou navegador manualmente.
- **Servidor HTTPS na rede local (LAN)**: gera certificado TLS autoassinado em memória com o IP da rede local para liberar o **WebXR Secure Context** no Meta Quest 3, com redirecionamento automático de HTTP para HTTPS na rede local.
- **Biblioteca e Saves Centralizados no PC**: quando servido pelo executável portátil, ROMs, capas, Memory Cards e saves ficam gravados na pasta portátil `RetroDock_Data/` ao lado do `.exe`, sincronizados automaticamente entre o PC e qualquer Quest 3 conectado à rede. (Quando aberto em hospedagem estática, usa o `IndexedDB` local do navegador como fallback automático.)
- **Ponte Xbox 360 integrada em Rust puro** (`vigem-client`), sem precisar rodar um processo separado.

---

## Como Usar (Recomendado — Windows + Meta Quest 3)

1. Baixe a versão mais recente de **`RetroDock_XR_Portable.exe`** na aba **[Releases](../../releases)** do repositório.
2. *(Opcional, recomendado para jogar jogos de PC com controle via PC Link)* Instale o driver **[ViGEmBus](https://github.com/nefarius/ViGEmBus/releases)** no Windows.
3. Execute **`RetroDock_XR_Portable.exe`**. Ele abrirá automaticamente a janela do app em modo **Windows PC Host** e iniciará:
   - App local no PC: `http://127.0.0.1:8080/?mode=pchost`
   - Servidor HTTPS na rede local para o Quest 3: `https://<IP-DO-SEU-PC>:8443`
   - Ponte de controle Xbox 360: `ws://127.0.0.1:8765`
4. **Adicione suas ROMs**:
   - Clique em **`+ Importar ROMs no PC`** na barra superior do app, **ou**
   - Clique em **`Abrir Pasta ROMs/Saves`** e solte seus arquivos de ROM diretamente em `RetroDock_Data/roms/`.
5. **Conecte o Meta Quest 3** na mesma rede Wi-Fi, abra o navegador do Quest e acesse o endereço `https://<IP-DO-SEU-PC>:8443` exibido no topo da janela (na primeira vez, clique em *Avançado → Prosseguir* para aceitar o certificado local) e toque em **`ENTER MIXED REALITY`**.

### Estrutura da Pasta Portátil (`RetroDock_Data/`)

Criada automaticamente ao lado do `RetroDock_XR_Portable.exe`:

```text
RetroDock_Data/
├── roms/               # Arquivos de ROM (.sfc, .gba, .gb, .gbc, .md, .nes, etc.)
├── covers/             # Capas dos cartuchos em cache (.png)
├── saves/              # Save states (.state), SRAM (.sram) e índice de saves
├── memory_cards.json   # Registro dos Memory Cards físicos personalizados
├── roms_index.json     # Índice de metadados das ROMs
└── webview-cache/      # Cache isolado do WebView2
```

### Opções de Linha de Comando e Variáveis de Ambiente (App Rust)

| Flag / Variável | Descrição | Padrão |
| :--- | :--- | :--- |
| `--browser` | Abre no navegador padrão do sistema em vez da janela WebView2 | Desativado |
| `--headless` / `--no-window` | Executa apenas o servidor LAN + Vault + ponte Xbox sem abrir janela | Desativado |
| `RETRODOCK_DATA_DIR` | Define um caminho customizado para a pasta `RetroDock_Data` | `./RetroDock_Data` ao lado do `.exe` |
| `RETRODOCK_HTTP_PORT` | Porta HTTP local para o PC Host | `8080` |
| `RETRODOCK_HTTPS_PORT` | Porta HTTPS LAN para headsets WebXR | `8443` |
| `RETRODOCK_WS_PORT` | Porta WebSocket local da ponte Xbox 360 | `8765` |

---

## Desenvolvimento Local

### Pré-requisitos
- **Node.js 22+** (ou Bun)
- **Rust (stable)** — apenas se desejar compilar o aplicativo desktop portátil em `desktop-server/`

### 1. Rodar o Frontend WebXR em Modo Dev

```bash
npm install
npm run dev
```

O servidor Vite ficará disponível em `http://localhost:3000`.

### 2. Validar Tipos e Gerar Build de Produção

```bash
npm run lint
npm run build
```

### 3. Compilar o Aplicativo Portátil em Rust (Windows)

```powershell
npm run build
Remove-Item -Recurse -Force desktop-server/web-dist/*
Copy-Item -Recurse dist/* desktop-server/web-dist/
cargo build --release --manifest-path desktop-server/Cargo.toml
```

O binário final será gerado em `desktop-server/target/release/retrodock-xr-portable.exe`.

---

## Arquitetura do Projeto

```text
.
├── src/
│   ├── audio/          # Torre A/V, MasterAudioBus, síntese de física e efeitos
│   ├── cartridges/     # Geometria 3D, rótulos e física dos cartuchos
│   ├── console/        # ConsoleDeck, controles físicos e temas modulares
│   ├── emulation/      # EmulatorBridge (Nostalgist.js / RetroArch WASM)
│   ├── environment/    # Modos de ambiente (Passthrough, Void, Warm 90s)
│   ├── hardware/       # Memory Cards, Play Lock, plugs de controle, lixeira ROM
│   ├── input/          # InputRouter e remapeamento de controles
│   ├── netplay/        # Multiplayer P2P e avatar espacial
│   ├── pclink/         # Streamer WebRTC 60fps e receptor PC Link
│   ├── physics/        # Mundo físico (cannon-es) e colisões
│   ├── screen/         # Tela CRT com shader e ajustes visuais
│   ├── station/        # Orquestração da cena espacial de 3 estações
│   ├── storage/        # QuestRetroVaultDB (Host PC Vault + fallback IndexedDB)
│   └── ui/             # Landing page 2D, PC Host Hub e controles do servidor LAN
├── desktop-server/     # Aplicativo portátil em Rust (WebView2 + Axum HTTPS + Vault + ViGEm)
├── pc-host/            # Bridge standalone em Python (Quest3_XboxBridge.exe)
└── .github/workflows/  # CI/CD com SemVer, Changelog e GitHub Releases
```

---

## Versionamento e Releases (GitHub Actions)

O workflow `.github/workflows/release.yml` automatiza versionamento SemVer, geração de changelog e publicação de releases no GitHub:

- **Disparo automático**: commits na branch `main` seguindo **Conventional Commits** (`feat:`, `fix:`, `perf:`, `refactor:`, `BREAKING CHANGE:`) ou push de tags `v*.*.*`.
- **Disparo manual (`workflow_dispatch`)**: permite escolher incremento (`patch`, `minor`, `major`, `prerelease` ou versão `custom`).
- **Artefatos gerados em cada release**:
  - `RetroDock_XR_Portable-<tag>-win64.exe` e `RetroDock_XR_Portable.exe` — App desktop portátil tudo-em-um em Rust (WebView2 + LAN HTTPS + Vault + Xbox Bridge).
  - `RetroDock-XR-web-<tag>.zip` e `.tar.gz` — Bundle de produção WebXR para hospedagem estática.
  - `Quest3_XboxBridge-<tag>-win64.exe` e `Quest3_XboxBridge.exe` — Bridge standalone do controle Xbox 360.
  - `SHA256SUMS.txt` — Checksums SHA-256 de todos os arquivos publicados.

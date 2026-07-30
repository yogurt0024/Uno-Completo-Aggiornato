# UNO Online – modalità personalizzabili

Gioco di carte online sincronizzato per PC, Android e iPhone, da 2 a 4 giocatori.

## Funzioni

- Stanze private con codice e link d'invito
- Catena dei **+2 soltanto con +2**
- Catena dei **+4 soltanto con +4**
- Nessuna possibilità di ribattere un +2 con un +4 o viceversa
- Pesca a strascico opzionale
- Possibilità di giocare più carte identiche insieme
- Regole selezionabili durante la creazione della stanza
- Effetti sonori generati dal browser
- Avviso sonoro quando un giocatore resta con una carta
- Voce “UNO!” quando viene premuto il pulsante UNO
- Segnalazione di chi dimentica di chiamare UNO
- Riconnessione automatica e richieste protette dai doppi clic/ripetizioni
- Endpoint di controllo: `/api/health`

## Pubblicazione su Render

1. Carica nella repository GitHub direttamente:
   - `server.js`
   - `package.json`
   - cartella `public`
   - `.gitignore`
2. Su Render crea o aggiorna il **Web Service** collegato alla repository.
3. Build Command: `npm install`
4. Start Command: `npm start`
5. Health Check Path: `/api/health`

## Aggiornamento di un progetto già online

Sostituisci su GitHub questi file:

- `server.js`
- `public/index.html`
- `public/app.js`
- `public/style.css`
- `README.md` facoltativo

Render eseguirà automaticamente un nuovo deploy.

## Nota su Render gratuito

Le stanze sono salvate nella memoria del server. Se Render spegne o riavvia il servizio, la stanza attiva viene persa e bisogna crearne una nuova.

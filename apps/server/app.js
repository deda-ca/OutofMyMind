// The entry point for hosts that run the app through a loader (e.g. cPanel's Setup Node.js App on LiteSpeed): set it as
// the application's startup file.
//
// A loader runs this file itself, so process.argv[1] is the loader, not src/main.ts, and main.ts's "am I the entry
// file" check never starts the server. This file starts it directly. `node app.js` works too.
//
// No top-level await: the loader may require() this file, which Node only allows for an ES module without one.
// The secrets are read from DOTENV_CONFIG_PATH (set it on the Node app), and the config file from JARVIS_CONFIG_FILE,
// usually in that .env and relative to its folder.
import { Server } from './src/server.ts';
import { handleShutdownSignals } from './src/main.ts';

Server.create()
    .then((server) => handleShutdownSignals(server))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });

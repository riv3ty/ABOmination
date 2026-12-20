// Einstieg: Styles laden, dann Anmeldung zeigen. Die App selbst startet erst nach dem Entsperren (auth.js → startApp).
import "./fonts/fonts.css";
import "./brand.css";
import "./styles.css";
import { startAuth } from "./auth.js";
import { setupPwa } from "./pwa.js";

// Auf der Rücksprung-Seite der Microsoft-Anmeldung (Popup, siehe Skript im <head>) nichts starten
if (!window.__aboCb) { setupPwa(); startAuth(); }

import './styles/tokens.css';
import './styles/base.css';
import './styles/ui.css';
import './styles/home.css';
import './styles/player.css';
import { App } from './ui/app.ts';

void new App(document.getElementById('app')!).start();

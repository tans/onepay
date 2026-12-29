import App from "./App.svelte";
import "../../public/daisyui.css";
import "./styles.css";

import { mount } from "svelte";

const target = document.getElementById("app");
if (!target) {
  throw new Error('Missing root element: <div id="app"></div>');
}

mount(App, { target });

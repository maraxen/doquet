import { mount } from "svelte";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/ui.css";
import "../styles/ruling.css";
import RulingShell from "../ruling/components/RulingShell.svelte";

mount(RulingShell, { target: document.getElementById("app")! });

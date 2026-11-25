import { render } from "preact";
import { createApi } from "./api";
import { Root } from "./app";
import "./styles.css";
import { telegramPort } from "./telegram";

const DEFAULT_DEV_NAME = "Dev Wearer";

const telegram = telegramPort();
const devName = new URLSearchParams(window.location.search).get("dev") || DEFAULT_DEV_NAME;
const connect = (authHeader: string) =>
  createApi({ baseUrl: "", authHeader, fetchImpl: (input, init) => fetch(input, init) });
const root = document.getElementById("app");

if (root) {
  render(
    <Root
      telegram={telegram}
      isDev={import.meta.env.DEV}
      devName={devName}
      connect={connect}
      clock={Date.now}
    />,
    root,
  );
}
telegram.ready();
telegram.expand();

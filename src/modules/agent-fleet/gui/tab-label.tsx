import logo from "./logo-32.png?inline";

/**
 * The Agent Fleet tab's content: the plugin logo, then the tab's name.
 *
 * A side panel tab renders in host chrome, outside `.bn-panel`, so the logo
 * carries its own inline box instead of a `bn-` class and a panel stylesheet
 * rule. The source is 32px for a 16px box, so HiDPI displays stay sharp, and it
 * is inlined into the bundle: the package ships one CommonJS file and no assets.
 *
 * The image is decorative. The tab's accessible name is its title, so alt text
 * repeating the name would announce it twice.
 */
export function TabLabel(props: { readonly name: string }) {
  return (
    <>
      <img
        src={logo}
        alt=""
        width="16"
        height="16"
        style={{ flex: "none", "border-radius": "3px", "margin-inline-end": "5px" }}
      />
      {props.name}
    </>
  );
}

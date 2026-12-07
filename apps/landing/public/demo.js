const tabList = document.querySelector(".preview-tabs");
const tabs = [...tabList.querySelectorAll("button")];
const originalLink = document.querySelector(".preview-original");

let activeTab = tabs[0];
let activePanel = document.getElementById("preview-lesen");
const mobilePreview = matchMedia(activePanel.querySelector("source").media);

function updateOriginalLink() {
  originalLink.href = mobilePreview.matches
    ? activePanel.querySelector("source").srcset
    : activePanel.querySelector("img").src;
}

function selectTab(tab) {
  activePanel.hidden = true;
  activeTab.setAttribute("aria-selected", "false");
  activeTab.tabIndex = -1;

  activeTab = tab;
  activePanel = document.getElementById(tab.getAttribute("aria-controls"));
  const template = activePanel.querySelector("template");
  if (template) {
    template.replaceWith(template.content);
  }
  activePanel.tabIndex = 0;
  activePanel.hidden = false;
  tab.setAttribute("aria-selected", "true");
  tab.tabIndex = 0;
  updateOriginalLink();
}

for (const tab of tabs) {
  const panel = document.getElementById(`preview-${tab.dataset.preview}`);
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", tab.id);
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-selected", "false");
  tab.setAttribute("aria-controls", panel.id);
  tab.tabIndex = -1;
  tab.addEventListener("click", () => selectTab(tab));
}

tabList.setAttribute("role", "tablist");
tabList.addEventListener("keydown", (event) => {
  const current = tabs.indexOf(event.target);
  const next = {
    ArrowLeft: (current + tabs.length - 1) % tabs.length,
    ArrowRight: (current + 1) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  }[event.key];

  if (next === undefined) {
    return;
  }
  event.preventDefault();
  selectTab(tabs[next]);
  tabs[next].focus();
});
mobilePreview.addEventListener("change", updateOriginalLink);
selectTab(activeTab);
tabList.hidden = false;

export async function openSignInModal(page) {
  await page.getByRole("banner").getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("dialog").getByRole("heading", { name: /Sign in/ }).waitFor();
}

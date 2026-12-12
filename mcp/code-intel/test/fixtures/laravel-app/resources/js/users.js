export async function loadUsers() {
  const response = await fetch("/users");
  return response.json();
}

export async function createUser(name) {
  return fetch("/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export async function adminUsers() {
  return axios.get("/admin/users");
}

export function userRoute() {
  return route("users.index");
}

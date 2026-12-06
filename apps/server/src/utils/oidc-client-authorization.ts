const formEncode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

export function oidcClientAuthorization(clientId: string, clientSecret: string): string {
	const credentials = Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString("base64");
	return `Basic ${credentials}`;
}

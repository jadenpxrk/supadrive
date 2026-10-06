import { Callout, Text } from "@supadrive/ui";

export function ErrorMessage({ message }: { message?: string }) {
  if (!message) {
    return null;
  }
  return (
    <Callout padding="sm" tone="danger">
      <Text leading="tight" tone="danger" weight="medium">{message}</Text>
    </Callout>
  );
}

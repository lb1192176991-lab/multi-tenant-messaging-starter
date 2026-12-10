import { splitVariables } from '@/lib/client/template-draft';

interface Props {
  body: string;
  // Values for the variables. A variable with a value shows the value, any other shows its {{name}} token.
  values?: Readonly<Record<string, string>>;
}

export function TemplateText({ body, values }: Props) {
  return (
    <p className="template-text">
      {splitVariables(body).map((segment) => {
        if (segment.variable === null) return segment.text;
        const value = values?.[segment.variable];
        return value && value.trim() !== '' ? (
          <span key={segment.at} className="var-filled">
            {value}
          </span>
        ) : (
          <mark key={segment.at} className="var">
            {segment.text}
          </mark>
        );
      })}
    </p>
  );
}

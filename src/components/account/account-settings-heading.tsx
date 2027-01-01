interface AccountSettingsHeadingProps {
  title: string;
  description: string;
}

export function AccountSettingsHeading({ title, description }: AccountSettingsHeadingProps) {
  return (
    <div>
      <h1 className="font-display text-[28px] leading-tight font-semibold text-foreground sm:text-[32px]">
        {title}
      </h1>
      <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted-foreground">{description}</p>
    </div>
  );
}

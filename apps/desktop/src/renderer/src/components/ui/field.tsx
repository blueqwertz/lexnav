import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { Label } from './label'

// The parts of shadcn/ui Field (https://ui.shadcn.com/docs/components/field) the app uses,
// Tailwind-3 port.

function FieldGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-group" className={cn('group/field-group flex w-full flex-col gap-6 [&>[data-slot=field-group]]:gap-4', className)} {...props} />
}

const fieldVariants = cva('group/field flex w-full gap-3 data-[invalid=true]:text-destructive', {
  variants: {
    orientation: {
      vertical: 'flex-col [&>*]:w-full [&>.sr-only]:w-auto',
      horizontal: 'flex-row items-center [&>[data-slot=field-label]]:flex-auto has-[>[data-slot=field-content]]:items-start'
    }
  },
  defaultVariants: { orientation: 'vertical' }
})

function Field({ className, orientation = 'vertical', ...props }: React.ComponentProps<'div'> & VariantProps<typeof fieldVariants>) {
  return <div role="group" data-slot="field" data-orientation={orientation} className={cn(fieldVariants({ orientation }), className)} {...props} />
}

function FieldContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-content" className={cn('group/field-content flex flex-1 flex-col gap-1.5 leading-snug', className)} {...props} />
}

function FieldLabel({ className, ...props }: React.ComponentProps<typeof Label>) {
  return <Label data-slot="field-label" className={cn('group/field-label peer/field-label flex w-fit gap-2 leading-snug group-data-[disabled=true]/field:opacity-50', className)} {...props} />
}

function FieldTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-label" className={cn('flex w-fit items-center gap-2 text-sm font-medium leading-snug', className)} {...props} />
}

function FieldDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="field-description" className={cn('text-sm font-normal leading-normal text-muted-foreground', className)} {...props} />
}

function FieldSeparator({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-separator" className={cn('h-px w-full bg-border', className)} {...props} />
}

function FieldError({ className, ...props }: React.ComponentProps<'div'>) {
  if (!props.children) return null
  return <div role="alert" data-slot="field-error" className={cn('text-sm font-normal text-destructive', className)} {...props} />
}

export { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSeparator, FieldTitle }

import { Card, CardContent } from '@/components/ui/card';
import { AlertCircle } from 'lucide-react';
import { Link } from 'wouter';

export default function NotFound() {
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background">
      <Card className="w-full max-w-md mx-4">
        <CardContent className="pt-6">
          <div className="flex mb-4 gap-2">
            <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
            <h1 className="text-2xl font-bold text-foreground">
              Page not found
            </h1>
          </div>

          <p className="mt-4 text-sm text-muted-foreground">
            The page you requested is unavailable or has moved.
          </p>
          <Link
            href="/trade"
            className="mt-5 inline-flex text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Return to the Trade terminal
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}

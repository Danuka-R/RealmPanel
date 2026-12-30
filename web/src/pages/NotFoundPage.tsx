import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { EmptyState } from '../ui';

export function NotFoundPage() {
  return (
    <div className="page">
      <div className="card">
        <EmptyState
          icon={<Compass size={34} />}
          title="Page not found"
          text="The page you were looking for does not exist. It may have been moved, or the link may be wrong."
          action={
            <Link to="/" className="btn btn-primary">
              <span>Back to my servers</span>
            </Link>
          }
        />
      </div>
    </div>
  );
}

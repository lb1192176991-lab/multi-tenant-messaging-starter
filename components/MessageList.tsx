import { channelName, price, when } from '@/lib/client/format';
import { formatPhone } from '@/lib/client/phone';
import type { MessageView } from '@/lib/client/types';
import { MessageStatusPill } from './Pill';

export function MessageList({ messages }: { messages: MessageView[] }) {
  return (
    <ul className="list">
      {messages.map((message) => (
        <MessageRow key={message.id} message={message} />
      ))}
    </ul>
  );
}

function MessageRow({ message }: { message: MessageView }) {
  const cost = price(message.price);
  return (
    <li className="msg">
      <div className="msg-head">
        <strong>{message.contactName ?? formatPhone(message.phone)}</strong>
        {message.contactName && <span className="muted">{formatPhone(message.phone)}</span>}
        <MessageStatusPill status={message.status} />
      </div>
      <p className="msg-body">{message.body}</p>
      <p className="meta">
        <span>{channelName(message.channel)}</span>
        {cost && <span>Price as reported by Sent: {cost}</span>}
        <span>
          Sent <time dateTime={message.createdAt}>{when(message.createdAt)}</time>
        </span>
      </p>
      {(message.reason || message.fix) && (
        <div className="msg-why">
          {message.reason && (
            <p>
              {message.reason}
              {message.reasonCode && <span className="mono"> ({message.reasonCode})</span>}
            </p>
          )}
          {message.fix && (
            <p>
              <strong>Fix: </strong>
              {message.fix}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

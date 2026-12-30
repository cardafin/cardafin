use ledger.{
  Address, OutputReference, Token, Transaction, a_key, a_token, after, before,
  gets, gets_all, goes_on, has, here, in_sight, nothing_else, payable, same_ada,
}

pub type Loan {
  borrower: ByteArray,
  pay_to: Address,
  pledge: Token,
  amount: Int,
  back: Int,
  money: Token,
  lend_by: Int,
  until: Int,
  lender: Option<Lender>,
}

pub type Lender {
  key: ByteArray,
  pay_to: Address,
}

pub type Action {
  Lend(Lender)
  PayBack
  Keep
  TakeBack
}

/// It holds what is left for the loan.
validator borrow {
  spend(
    datum: Option<Loan>,
    action: Action,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(loan) = datum
    let now = here(self.inputs, own)
    when action is {
      // Whoever pays the borrower the amount, in this same transaction, is the lender. What was left stays where it is.
      Lend(lender) -> and {
          loan.lender == None,
          loan.amount > 0,
          loan.back >= loan.amount,
          loan.lend_by <= loan.until,
          a_key(lender.key),
          a_token(loan.pledge),
          a_token(loan.money),
          payable(lender.pay_to, now),
          payable(loan.pay_to, now),
          nothing_else(now.value, loan.pledge, loan.money),
          before(self, loan.lend_by),
          in_sight(self, loan.until),
          gets(self, loan.pay_to, loan.money, loan.amount, own),
          goes_on(self, now, Loan { ..loan, lender: Some(lender) }, now.value),
          same_ada(self, now, now.value),
        }
      // Whoever pays the lender back in time frees it: for the borrower, or to the borrower.
      PayBack -> {
        expect Some(lender) = loan.lender
        and {
          before(self, loan.until),
          gets(self, lender.pay_to, loan.money, loan.back, own),
          has(self.extra_signatories, loan.borrower) || gets_all(
            self,
            loan.pay_to,
            now.value,
            own,
          ),
        }
      }
      // Not paid back in time: it is the lender's.
      Keep -> {
        expect Some(lender) = loan.lender
        after(self, loan.until) && has(self.extra_signatories, lender.key)
      }
      // While nobody has lent, the borrower can have it back. After the last day to lend anybody can send it back to them.
      TakeBack ->
        loan.lender == None && (
          has(self.extra_signatories, loan.borrower) || and {
            after(self, loan.lend_by),
            payable(loan.pay_to, now),
            gets_all(self, loan.pay_to, now.value, own),
          }
        )
    }
  }

  else(_) {
    fail
  }
}

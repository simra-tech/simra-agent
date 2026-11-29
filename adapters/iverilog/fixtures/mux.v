// A 2-to-1 multiplexer without a clock: a public test design of the iverilog adapter.
module mux (
    input  wire       sel,
    input  wire [3:0] a,
    input  wire [3:0] b,
    output wire [3:0] y
);
    assign y = sel ? b : a;
endmodule

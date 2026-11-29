// Two clock domains in one block, with no path between them: a public test design.
module two_clocks (
    input  wire       ca,
    input  wire       cb,
    input  wire [7:0] a,
    input  wire [7:0] b,
    output reg  [7:0] ya,
    output reg  [7:0] yb
);
    reg [7:0] ra, rb;
    always @(posedge ca) begin
        ra <= a;
        ya <= ya + ra;
    end
    always @(posedge cb) begin
        rb <= b;
        yb <= yb + rb;
    end
endmodule
